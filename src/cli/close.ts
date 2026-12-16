/**
 * Run the close set: realistic month-end workpapers where the agent must book what it can, reconcile, and report the rest.
 *
 *   npm run close                                   # shows the plan and a cost estimate, spends nothing
 *   npm run close -- --run --repeat 3 --max-cost 8  # paid: calls the Claude API
 *   npm run close -- --cases close-brokerage-03
 */
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import { addUsage, costUsd, noUsage, RunFailed, type Effort } from "../agent/model";
import { judgeReported, renderClose, runCloseAgent } from "../close/agent";
import { CLOSE_CASES } from "../close/catalog";
import { gradeClose, type CloseGrade } from "../close/grade";
import { CloseAnswer, toCloseInput, type CloseCase } from "../close/types";

const root = path.join(import.meta.dirname, "..", "..");
const { values: v } = parseArgs({ options: {
  run: { type: "boolean", default: false }, cases: { type: "string" }, repeat: { type: "string", default: "1" }, effort: { type: "string", default: "high" },
  model: { type: "string", default: "claude-opus-5-5" }, "max-cost": { type: "string", default: "5" }, concurrency: { type: "string", default: "4" },
} });
const want = v.cases?.split(",");
const cases = CLOSE_CASES.filter((c) => !want || want.includes(c.id));
if (want && cases.length !== want.length) throw new Error("One of those case names does not exist.");
const repeat = Number(v.repeat), maxCost = Number(v["max-cost"]), model = v.model!;
const JUDGE_MODEL = "claude-opus-5-5";

// A guess until the first run gives real numbers: several turns over the same files, with 8,000 to 20,000 tokens written.
const chars = cases.reduce((a, c) => a + JSON.stringify(renderClose(toCloseInput(c)).filter((b) => b.type === "text")).length, 0);
const pages = cases.reduce((a, c) => a + c.files.filter((f) => f.name.endsWith(".pdf")).reduce((n, f) => n + f.pages.length, 0), 0);
const inTok = repeat * (chars / 2.1 + pages * 3000 + cases.length * 2000);
const guess = (out: number) => costUsd(model, { ...noUsage(), cache_write_tokens: inTok, cache_read_tokens: inTok * 4, output_tokens: out * cases.length * repeat }) ?? NaN;
console.log(`\n${cases.length} cases x ${repeat}, ${model}, effort ${v.effort}. Rough cost $${guess(8000).toFixed(2)} to $${guess(20000).toFixed(2)}; no new case starts past $${maxCost.toFixed(2)}.`);
if (!v.run) {
  console.log("Nothing was called or spent. Add --run to start.\n");
  process.exit(0);
}

const env = path.join(root, ".env.local");
if (fs.existsSync(env)) process.loadEnvFile(env);
const client = new Anthropic({ maxRetries: 6 });
interface Row { caseId: string; attempt: number; seconds: number; output: unknown; toolCalls: number; judge: Record<string, { pass: boolean; reason: string }>; grade: CloseGrade }
const rows: Row[] = [];
const spent = noUsage(), judged = noUsage();
const usd = () => (costUsd(model, spent) ?? 0) + (costUsd(JUDGE_MODEL, judged) ?? 0);
const notScored: string[] = [];

async function one(c: CloseCase, attempt: number) {
  if (usd() >= maxCost) return void notScored.push(`${c.id} #${attempt}: spend cap reached`);
  try {
    const t = performance.now();
    const r = await runCloseAgent(client, toCloseInput(c), model, v.effort as Effort);
    const seconds = Number(((performance.now() - t) / 1000).toFixed(1));
    addUsage(spent, r.usage);
    const judge: Row["judge"] = {};
    const readable = CloseAnswer.safeParse(r.output);
    if (readable.success) for (const o of c.expected.openItems) {
      const j = await judgeReported(client, o.issue, readable.data, JUDGE_MODEL);
      addUsage(judged, j.usage);
      judge[o.key] = { pass: j.pass, reason: j.reason };
    }
    const grade = gradeClose(c, r.output, Object.fromEntries(Object.entries(judge).map(([k, j]) => [k, j.pass])));
    rows.push({ caseId: c.id, attempt, seconds, output: r.output, toolCalls: r.toolCalls, judge, grade });
    console.log(`#${attempt} ${c.id.padEnd(20)} ${grade.outcome.padEnd(16)} ${seconds}s  ${grade.problems.slice(0, 3).join(" ")}`);
  } catch (e) {
    if (e instanceof RunFailed) addUsage(spent, e.usage);
    const err = e instanceof RunFailed ? e.reason : e;
    if (err instanceof Anthropic.APIError && [400, 401, 403, 404].includes(err.status ?? 0)) throw err;
    notScored.push(`${c.id} #${attempt}: ${String(err).slice(0, 200)}`);
  }
}

const queue = Array.from({ length: repeat }, (_, i) => cases.map((c) => [c, i + 1] as const)).flat();
let stopped: unknown;
await Promise.all(Array.from({ length: Number(v.concurrency) }, async () => {
  try {
    for (let j = queue.shift(); j && !stopped; j = queue.shift()) await one(...j);
  } catch (e) {
    stopped = e;
  }
}));
rows.sort((a, b) => a.caseId.localeCompare(b.caseId) || a.attempt - b.attempt);
const count: Record<string, number> = {};
for (const r of rows) count[r.grade.outcome] = (count[r.grade.outcome] ?? 0) + 1;
console.log(`\n${JSON.stringify(count)} of ${rows.length}. Spent about $${usd().toFixed(2)}.${notScored.length ? `\nNot scored:\n${notScored.join("\n")}` : ""}`);
// Saved even when a run stops early, because the answers are already paid for.
const dir = path.join(root, "runs", "close", new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19));
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, "results.json"), JSON.stringify({ meta: { model, effort: v.effort, repeat, costUsd: Number(usd().toFixed(4)), ranAt: new Date().toISOString(), notScored }, count, rows }, null, 2) + "\n");
console.log(`Saved to ${path.relative(root, dir)}/\n`);
if (stopped) throw stopped;
