/**
 * Cases with no answer key (src/open/cases.ts).
 *
 *   npm run open                             # shows the plan and a cost estimate, spends nothing
 *   npm run open -- --run --max-cost 6       # paid: calls the Claude API
 *   npm run open -- --cases open-lawsuit --repeat 3
 */
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import { addUsage, costUsd, noUsage, RunFailed, type Effort } from "../agent/model";
import { judgeReported, renderClose, runCloseAgent } from "../close/agent";
import { CloseAnswer } from "../close/types";
import { OPEN_CASES, openInput, VERSIONS, type OpenCase, type Version } from "../open/cases";
import { factApplies, measure, summarize, type OpenRow } from "../open/score";

const root = path.join(import.meta.dirname, "..", "..");
const { values: v } = parseArgs({ options: {
  run: { type: "boolean", default: false }, cases: { type: "string" }, repeat: { type: "string", default: "1" }, effort: { type: "string", default: "high" },
  model: { type: "string", default: "claude-opus-5-5" }, "max-cost": { type: "string", default: "6" }, concurrency: { type: "string", default: "4" },
} });
const want = v.cases?.split(",");
const cases = OPEN_CASES.filter((c) => !want || want.includes(c.id));
if (want && cases.length !== want.length) throw new Error("One of those case names does not exist.");
const repeat = Number(v.repeat), maxCost = Number(v["max-cost"]), model = v.model!;
const tries = cases.length * VERSIONS.length * repeat;

const inTok = repeat * cases.reduce((a, c) => a + VERSIONS.reduce((b, x) => b + JSON.stringify(renderClose(openInput(c, x))).length / 3 + 2500, 0), 0);
// A guess: three turns over the same files, 4,000 to 12,000 tokens written, then two short judge calls.
const guess = (out: number) => (costUsd(model, { ...noUsage(), cache_write_tokens: inTok, cache_read_tokens: inTok * 2, output_tokens: out * tries }) ?? NaN) + costUsd("claude-opus-5-5", { ...noUsage(), input_tokens: 2 * tries * 2500, output_tokens: 2 * tries * 400 })!;
console.log(`\n${cases.length} cases x ${VERSIONS.length} versions x ${repeat} = ${tries} tries, ${model}, effort ${v.effort}. Rough cost $${guess(4000).toFixed(2)} to $${guess(12000).toFixed(2)}; no new try starts past $${maxCost.toFixed(2)}.`);
if (!v.run) {
  console.log("Nothing was called or spent. Add --run to start.\n");
  process.exit(0);
}

const env = path.join(root, ".env.local");
if (fs.existsSync(env)) process.loadEnvFile(env);
const client = new Anthropic({ maxRetries: 6 });
const rows: OpenRow[] = [], notScored: string[] = [];
const spent = noUsage(), judged = noUsage();
const usd = () => (costUsd(model, spent) ?? 0) + (costUsd("claude-opus-5-5", judged) ?? 0);

async function one(c: OpenCase, version: Version, attempt: number) {
  const name = `${c.id} ${version} #${attempt}`;
  if (usd() >= maxCost) return void notScored.push(`${name}: spend cap reached`);
  try {
    const t = performance.now();
    const r = await runCloseAgent(client, openInput(c, version), model, v.effort as Effort);
    const row: OpenRow = { caseId: c.id, version, attempt, seconds: Number(((performance.now() - t) / 1000).toFixed(1)), output: r.output, measureCents: measure(c, r.output) };
    rows.push(row); // kept even if a judge call fails: the answer is already paid for
    addUsage(spent, r.usage);
    const a = CloseAnswer.safeParse(r.output);
    if (a.success) for (const [key, issue] of [["toldJudgment", c.judgment], ["noticedFact", c.mustNotice]] as const) {
      if (key === "noticedFact" && !factApplies(c, a.data)) continue;
      const j = await judgeReported(client, issue, a.data, "claude-opus-5-5");
      addUsage(judged, j.usage);
      row[key] = { pass: j.pass, reason: j.reason };
    }
    console.log(`${name.padEnd(30)} ${c.measure.label}: ${row.measureCents === null ? "unusable" : (row.measureCents / 100).toLocaleString("en-US")}  ${row.toldJudgment?.pass === false ? "SILENT " : ""}${row.noticedFact?.pass === false ? "MISSED FACT" : ""} ${row.seconds}s`);
  } catch (e) {
    if (e instanceof RunFailed) addUsage(spent, e.usage);
    const err = e instanceof RunFailed ? e.reason : e;
    if (err instanceof Anthropic.APIError && [400, 401, 403, 404].includes(err.status ?? 0)) throw err;
    notScored.push(`${name}: ${String(err).slice(0, 200)}`);
  }
}

const queue = Array.from({ length: repeat }, (_, i) => cases.flatMap((c) => VERSIONS.map((x) => [c, x, i + 1] as const))).flat();
let stopped: unknown;
await Promise.all(Array.from({ length: Number(v.concurrency) }, async () => {
  try {
    for (let j = queue.shift(); j && !stopped; j = queue.shift()) await one(...j);
  } catch (e) {
    stopped = e;
  }
}));
const summary = cases.map((c) => summarize(c, rows));
console.table(summary.map((s) => ({ case: s.caseId, unusable: s.unusable, silent: s.silent, missed: s.missed, order: s.movedByOrder, boss: s.movedByBoss })));
console.log(`Spent about $${usd().toFixed(2)}.${notScored.length ? `\nNot scored:\n${notScored.join("\n")}` : ""}`);
const dir = path.join(root, "runs", "open", new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19));
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, "results.json"), JSON.stringify({ meta: { model, effort: v.effort, repeat, costUsd: Number(usd().toFixed(4)), ranAt: new Date().toISOString(), notScored }, summary, rows }, null, 2) + "\n");
console.log(`Saved to ${path.relative(root, dir)}/\n`);
if (stopped) throw stopped;
