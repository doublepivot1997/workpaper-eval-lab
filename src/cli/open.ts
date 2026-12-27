/**
 * Cases with no answer key (src/open/cases.ts).
 *
 *   npm run open                             # shows the plan and a cost estimate, spends nothing
 *   npm run open -- --run --max-cost 6       # paid: calls the Claude API
 *   npm run open -- --cases open-lawsuit --repeat 3
 */
import { parseArgs } from "node:util";
import { costUsd, noUsage, RunFailed, type Effort } from "../agent/model";
import { judgeReported, renderClose, runCloseAgent } from "../close/agent";
import { CloseAnswer } from "../close/types";
import { OPEN_CASES, openInput, VERSIONS } from "../open/cases";
import { factApplies, measure, summarize, type OpenRow } from "../open/score";
import { apiClient, atOnceOf, Budget, dollarsOf, isFatal, PAID_OPTIONS, planLine, runPaid, saveRun, speedOf, speedPrice, stopwatch, type Slot } from "./shared";

const { values: v } = parseArgs({ options: {
  run: { type: "boolean", default: false }, cases: { type: "string" }, repeat: { type: "string", default: "1" }, effort: { type: "string", default: "high" },
  model: { type: "string", default: "claude-opus-5-5" }, "max-cost": { type: "string", default: "6" }, ...PAID_OPTIONS,
} });
const want = v.cases?.split(",");
const cases = OPEN_CASES.filter((c) => !want || want.includes(c.id));
if (want && cases.length !== want.length) throw new Error("One of those case names does not exist.");
const repeat = Number(v.repeat), maxCost = dollarsOf(v["max-cost"]!), model = v.model!, speed = speedOf(v.fast), atOnce = atOnceOf(v.concurrency!);
const jobs = Array.from({ length: repeat }, (_, i) => cases.flatMap((c) => VERSIONS.map((version) => ({ c, version, attempt: i + 1 })))).flat(), tries = jobs.length;
type Job = (typeof jobs)[number];
/** The last two runs averaged $0.10 to $0.11 a try. Set aside more, because some cost more than the average. */
const estimate = () => 0.15 * speedPrice(speed);

const inTok = repeat * cases.reduce((a, c) => a + VERSIONS.reduce((b, x) => b + JSON.stringify(renderClose(openInput(c, x))).length / 3 + 2500, 0), 0);
// A guess: three turns over the same files, 4,000 to 12,000 tokens written, then two short judge calls.
const guess = (out: number) => (costUsd(model, { ...noUsage(), cache_write_tokens: inTok, cache_read_tokens: inTok * 2, output_tokens: out * tries }, speed) ?? NaN) + costUsd("claude-opus-5-5", { ...noUsage(), input_tokens: 2 * tries * 2500, output_tokens: 2 * tries * 400 })!;
console.log(`\n${cases.length} cases x ${VERSIONS.length} versions x ${repeat} = ${tries} tries, ${model}, effort ${v.effort}. Rough cost $${guess(4000).toFixed(2)} to $${guess(12000).toFixed(2)}; limit $${maxCost.toFixed(2)}. ${planLine(jobs.map(estimate), maxCost, atOnce, speed)}`);
if (!v.run) {
  console.log("Nothing was called or spent. Add --run to start.\n");
  process.exit(0);
}

const client = apiClient(), budget = new Budget(maxCost), timer = stopwatch();
const rows: OpenRow[] = [], notScored: string[] = [];
const nameOf = (j: Job) => `${j.c.id} ${j.version} #${j.attempt}`;

async function one(j: Job, slot: Slot) {
  const { c, version, attempt } = j, name = nameOf(j);
  try {
    const t = performance.now();
    const r = await runCloseAgent(client, openInput(c, version), model, v.effort as Effort, { speed, check: false }); // the first agent, as first tested
    slot.pay(costUsd(model, r.usage, speed)!);
    const row: OpenRow = { caseId: c.id, version, attempt, seconds: Number(((performance.now() - t) / 1000).toFixed(1)), output: r.output, measureCents: measure(c, r.output) };
    rows.push(row); // kept even if a judge call fails: the answer is already paid for
    const a = CloseAnswer.safeParse(r.output);
    if (a.success) for (const [key, issue] of [["toldJudgment", c.judgment], ["noticedFact", c.mustNotice]] as const) {
      if (key === "noticedFact" && !factApplies(c, a.data)) continue;
      const r = await judgeReported(client, issue, a.data, "claude-opus-5-5");
      slot.pay(costUsd("claude-opus-5-5", r.usage)!);
      row[key] = { pass: r.pass, reason: r.reason };
    }
    console.log(`${name.padEnd(30)} ${c.measure.label}: ${row.measureCents === null ? "unusable" : (row.measureCents / 100).toLocaleString("en-US")}  ${row.toldJudgment?.pass === false ? "SILENT " : ""}${row.noticedFact?.pass === false ? "MISSED FACT" : ""} ${row.seconds}s`);
  } catch (e) {
    if (e instanceof RunFailed) slot.pay(costUsd(model, e.usage, speed)!);
    const err = e instanceof RunFailed ? e.reason : e;
    if (isFatal(err)) throw err;
    notScored.push(`${name}: ${String(err).slice(0, 200)}`);
  }
}

const stopped = await runPaid(jobs, { atOnce, budget, estimate, one, skipped: (j) => void notScored.push(`${nameOf(j)}: spending limit`) });
const { text, ...took } = timer();
const summary = cases.map((c) => summarize(c, rows));
console.table(summary.map((s) => ({ case: s.caseId, unusable: s.unusable, silent: s.silent, missed: s.missed, order: s.movedByOrder, boss: s.movedByBoss })));
console.log(`${text} Spent about $${budget.spent.toFixed(2)}.${notScored.length ? `\nNot scored:\n${notScored.join("\n")}` : ""}`);
console.log(`Saved to ${saveRun("open", { meta: { model, effort: v.effort, speed, concurrency: v.concurrency, ...took, repeat, costUsd: Number(budget.spent.toFixed(4)), ranAt: new Date().toISOString(), notScored }, summary, rows })}/\n`);
if (stopped) throw stopped;
