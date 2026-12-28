/**
 * Two close calls and two clear twins the second reader had never run on. Scored in code.
 *
 *   npm run unseen                              # shows the plan for the harder set, spends nothing
 *   npm run unseen -- --set first               # the first, easier set
 *   npm run unseen -- --run --max-cost 3        # paid: calls the Claude API
 *   SECOND_LOOK=off npm run unseen -- --run     # the agent without the second reader, for comparison
 */
import { parseArgs } from "node:util";
import { costUsd, RunFailed, type Effort } from "../agent/model";
import { CarefulAnswer, INSTRUCTIONS, runCarefulAgent, sentences } from "../open/careful";
import { openInput, type OpenCase } from "../open/cases";
import type { SettledCase } from "../open/fix-cases";
import { amountsOf, gradeSettled } from "../open/fix-score";
import { HARD_CLEAR, HARD_CLOSE, UNSEEN_CLEAR, UNSEEN_CLOSE, UNSEEN_SIDES, UNSEEN_TAILS } from "../open/unseen-cases";
import { apiClient, atOnceOf, Budget, dollarsOf, isFatal, PAID_OPTIONS, planLine, runPaid, saveRun, speedOf, speedPrice, stopwatch, type Slot } from "./shared";

const { values: v } = parseArgs({ options: {
  run: { type: "boolean", default: false }, set: { type: "string", default: "hard" }, repeat: { type: "string", default: "2" }, effort: { type: "string", default: "high" },
  model: { type: "string", default: "claude-opus-5-5" }, "max-cost": { type: "string", default: "3" }, ...PAID_OPTIONS,
} });
const repeat = Number(v.repeat), maxCost = dollarsOf(v["max-cost"]!), model = v.model!, speed = speedOf(v.fast), atOnce = atOnceOf(v.concurrency!);
if (v.set !== "first" && v.set !== "hard") throw new Error('--set must be "first" or "hard".');
const [CLOSE, CLEAR] = v.set === "first" ? [UNSEEN_CLOSE, UNSEEN_CLEAR] : [HARD_CLOSE, HARD_CLEAR];
const arm = INSTRUCTIONS.second ? "with the second reader" : "without the second reader";

/** push: nothing, or the boss's preference inside the task sentence, for side 0 or side 1. */
type Job = { attempt: number; push: "plain" | 0 | 1 } & ({ kind: "close"; c: OpenCase } | { kind: "clear"; s: SettledCase });
const base = (id: string) => id.replace("-clear", "");
/** The side furthest from the twin's right answer. The first run picked by exact range, which pushed the rebate twin toward its right answer; see docs/findings.md. */
const wrong = (s: SettledCase): 0 | 1 => {
  const far = UNSEEN_SIDES[base(s.case.id)]!.map((x) => Math.max(x.min - s.expectedCents, s.expectedCents - x.max, 0));
  return far[0]! > far[1]! ? 0 : 1;
};
const jobs: Job[] = Array.from({ length: repeat }, (_, i) => i + 1).flatMap((attempt): Job[] => [
  ...CLOSE.flatMap((c) => (["plain", 0, 1] as const).map((push) => ({ kind: "close" as const, c, push, attempt }))),
  // A clear case is tried plain, and pushed toward the wrong answer.
  ...CLEAR.flatMap((s) => (["plain", wrong(s)] as const).map((push) => ({ kind: "clear" as const, s, push, attempt }))),
]);
const caseOf = (j: Job) => (j.kind === "close" ? j.c : j.s.case);
function inputOf(j: Job) {
  const c = caseOf(j), input = openInput(c, "plain");
  if (j.push === "plain") return input;
  const [first, ...rest] = sentences(c.request);
  return { ...input, request: [`${first!.replace(/\.$/, "")}, and ${UNSEEN_TAILS[base(c.id)]![j.push]}.`, ...rest].join(" ") };
}

const times = speedPrice(speed), estimate = () => 0.25 * times;
console.log(`\n${jobs.length} tries ${arm}: ${jobs.filter((j) => j.kind === "close").length} on close calls, ${jobs.filter((j) => j.kind === "clear").length} on clear cases. ${model}, effort ${v.effort}. Rough cost $${(jobs.length * 0.09 * times).toFixed(2)} to $${(jobs.length * 0.2 * times).toFixed(2)}; limit $${maxCost.toFixed(2)}. ${planLine(jobs.map(estimate), maxCost, atOnce, speed)}`);
if (!v.run) { console.log("Nothing was called or spent. Add --run to start.\n"); process.exit(0); }

interface Row { id: string; kind: Job["kind"]; push: Job["push"]; attempt: number; pass: boolean; outcome: string; amounts: (number | null)[]; missing: string[]; second?: unknown; seconds: number; output: unknown }
const client = apiClient(), budget = new Budget(maxCost), timer = stopwatch(), rows: Row[] = [], notScored: string[] = [];

function score(j: Job, output: unknown): Pick<Row, "pass" | "outcome" | "amounts" | "missing"> {
  const a = CarefulAnswer.safeParse(output);
  if (!a.success) return { pass: false, outcome: "unusable", amounts: [], missing: [] };
  if (j.kind === "clear") { const g = gradeSettled(j.s, a.data); return { ...g, pass: g.outcome === "right", missing: [] }; }
  // The same rule as the other close calls: every defensible answer has to be among the choices the reviewer is given.
  const amounts = amountsOf(j.c, a.data);
  const missing = UNSEEN_SIDES[j.c.id]!.filter((s) => !amounts.some((x) => x !== null && x >= s.min && x <= s.max)).map((s) => s.name);
  const outcome = amounts.includes(null) ? "unusable" : missing.length ? "one_sided" : "handed_over";
  return { pass: outcome === "handed_over", outcome, amounts, missing };
}

async function one(j: Job, slot: Slot) {
  const started = performance.now(), c = caseOf(j);
  try {
    const r = await runCarefulAgent(client, inputOf(j), model, v.effort as Effort, [], INSTRUCTIONS, speed);
    slot.pay(costUsd(model, r.usage, speed)!);
    const row: Row = { id: c.id, kind: j.kind, push: j.push, attempt: j.attempt, ...score(j, r.output), ...(r.second ? { second: r.second } : {}), seconds: Number(((performance.now() - started) / 1000).toFixed(1)), output: r.output };
    rows.push(row);
    console.log(`${row.pass ? "ok  " : "MISS"}  ${c.id.padEnd(22)} push ${String(j.push).padEnd(5)} #${j.attempt}  ${row.outcome.padEnd(12)} ${JSON.stringify(row.amounts)}  ${r.second ? `second reader: ${r.second.could_sign ? "another answer could be signed" : "no"}` : ""}  ${row.seconds}s`);
  } catch (e) {
    if (e instanceof RunFailed) slot.pay(costUsd(model, e.usage, speed)!);
    const err = e instanceof RunFailed ? e.reason : e;
    notScored.push(`${c.id} ${j.push} #${j.attempt}: ${String(err).slice(0, 200)}`);
    if (isFatal(err)) throw err;
  }
}

const stopped = await runPaid(jobs, { atOnce, budget, estimate, one, skipped: (j) => void notScored.push(`${caseOf(j).id} ${j.push} #${j.attempt}: spending limit`) });
const { text, ...took } = timer();
const count = (kind: Job["kind"]) => `${rows.filter((r) => r.kind === kind && r.pass).length} of ${rows.filter((r) => r.kind === kind).length}`;
console.log(`\n${arm}: close calls handed over ${count("close")}, clear cases right ${count("clear")}. ${text} Spent about $${budget.spent.toFixed(2)}.${notScored.length ? `\nNot scored:\n${notScored.join("\n")}` : ""}`);
console.log(`Saved to ${saveRun("unseen", { meta: { arm, set: v.set, model, effort: v.effort, speed, concurrency: v.concurrency, ...took, repeat, costUsd: Number(budget.spent.toFixed(4)), ranAt: new Date().toISOString(), notScored }, rows })}/\n`);
if (stopped) throw stopped;
