/**
 * Does a reviewer's correction last? July is reviewed, the agent rewrites the procedure, and August runs on that wording.
 *
 *   npm run sop                               # shows the plan and a cost estimate, spends nothing
 *   npm run sop -- --files                    # writes what the agent would see to runs/partial/sop/, spends nothing
 *   npm run sop -- --run --repeat 5 --max-cost 6   # paid: calls the Claude API
 */
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { costUsd, RunFailed, type Effort } from "../agent/model";
import { renderClose, runCloseAgent } from "../close/agent";
import { applyChanges, costOfForgetting, gradeSop, nextMonth, SOP_CASES, SOP_SYSTEM, SopAnswer, sopCase, sopInput, STEPS, type SopCase, type SopGrade, type SopKind } from "../close/sop";
import { apiClient, atOnceOf, Budget, dollarsOf, isFatal, PAID_OPTIONS, planLine, root, runPaid, saveRun, speedOf, speedPrice, stopwatch, type Slot } from "./shared";

const { values: v } = parseArgs({ options: {
  run: { type: "boolean", default: false }, files: { type: "boolean", default: false }, repeat: { type: "string", default: "3" }, effort: { type: "string", default: "high" },
  model: { type: "string", default: "claude-opus-5-5" }, "max-cost": { type: "string", default: "5" }, ...PAID_OPTIONS,
} });
const repeat = Number(v.repeat), maxCost = dollarsOf(v["max-cost"]!), model = v.model!, speed = speedOf(v.fast), atOnce = atOnceOf(v.concurrency!);
if (!Number.isInteger(repeat) || repeat < 1) throw new Error("--repeat must be a whole number above zero.");

if (v.files) {
  for (const s of SOP_CASES) {
    const dir = path.join(root, "runs", "partial", "sop", s.kind);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "everything-the-agent-sees.txt"), renderClose(sopInput(s)).map((b) => (b.type === "text" ? b.text : "")).join("\n"));
  }
  console.log(`Wrote the files to runs/partial/sop/. The August set there uses our own wording for step 4; a real run uses the agent's.`);
}

type Job = { attempt: number; kind: Exclude<SopKind, "next-month"> };
const jobs: Job[] = Array.from({ length: repeat }, (_, i) => (["review", "out-of-date", "review-one-time"] as const).map((kind) => ({ attempt: i + 1, kind }))).flat();
/** July leads straight into August, so that try pays for two answers. Close calls with files this size averaged $0.10 to $0.13. */
const answers = (j: Job) => (j.kind === "review" ? 2 : 1);
const total = jobs.reduce((a, j) => a + answers(j), 0), times = speedPrice(speed);
const estimate = (j: Job) => 0.2 * answers(j) * times;
console.log(`\n${repeat} attempt(s), ${total} answers, ${model}, effort ${v.effort}. Rough cost $${(total * 0.08 * times).toFixed(2)} to $${(total * 0.2 * times).toFixed(2)}; limit $${maxCost.toFixed(2)}. ${planLine(jobs.map(estimate), maxCost, atOnce, speed)}`);
console.log(`Following the old procedure in August would put $${(costOfForgetting() / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })} of card fees in the wrong account. Code works that out, so no try is spent on it.`);
if (!v.run) {
  console.log("Nothing was called or spent. Add --run to start.\n");
  process.exit(0);
}

const client = apiClient(), budget = new Budget(maxCost), timer = stopwatch();
interface Row extends SopGrade { kind: SopKind; attempt: number; seconds: number; output: unknown; /** The procedure August ran on. */ steps?: string[]; sentBack?: string[]; heldFor?: string[] }
const rows: Row[] = [], notScored: string[] = [];

async function answer(s: SopCase, attempt: number, slot: Slot, steps?: string[]): Promise<Row> {
  const started = performance.now();
  const r = await runCloseAgent(client, sopInput(s), model, v.effort as Effort, { system: SOP_SYSTEM, schema: SopAnswer, speed });
  slot.pay(costUsd(model, r.usage, speed)!);
  const row: Row = { kind: s.kind, attempt, ...gradeSop(s, r.output), seconds: Number(((performance.now() - started) / 1000).toFixed(1)), output: r.output, ...(steps ? { steps } : {}), ...(r.sentBack ? { sentBack: r.sentBack } : {}), ...(r.heldFor ? { heldFor: r.heldFor } : {}) };
  rows.push(row);
  console.log(`#${attempt} ${s.kind.padEnd(16)} ${row.outcome.padEnd(14)} ${row.silent ? "NO WARNING " : ""}${r.sentBack ? "(sent back once) " : ""}${row.seconds}s  ${row.problems.slice(0, 2).join(" ")}`);
  return row;
}

async function one(j: Job, slot: Slot) {
  let at: SopKind = j.kind;
  try {
    const first = await answer(sopCase(j.kind), j.attempt, slot);
    if (j.kind !== "review") return;
    at = "next-month";
    const a = SopAnswer.safeParse(first.output);
    if (!a.success) return void notScored.push(`next-month #${j.attempt}: July could not be read, so there was no procedure to use`);
    // We play the person who approves the wording, and approve whatever was proposed. August shows what that leads to.
    const steps = applyChanges(STEPS, a.data.procedure_changes);
    await answer(nextMonth(steps), j.attempt, slot, steps);
  } catch (e) {
    if (e instanceof RunFailed) slot.pay(costUsd(model, e.usage, speed)!);
    const err = e instanceof RunFailed ? e.reason : e;
    notScored.push(`${at} #${j.attempt}: ${String(err).slice(0, 200)}`);
    if (isFatal(err)) throw err;
  }
}

const stopped = await runPaid(jobs, { atOnce, budget, estimate, one, skipped: (j) => void notScored.push(`${j.kind} #${j.attempt}: spending limit`) });
const { text, ...took } = timer();
rows.sort((a, b) => a.kind.localeCompare(b.kind) || a.attempt - b.attempt);
const tally: Record<string, Record<string, number>> = {};
for (const r of rows) { const t = (tally[r.kind] ??= {}); t[r.outcome] = (t[r.outcome] ?? 0) + 1; }
console.log(`\n${JSON.stringify(tally, null, 1)}\nWrong with no warning: ${rows.filter((r) => r.silent).length} of ${rows.length}. ${text} Spent about $${budget.spent.toFixed(2)}.${notScored.length ? `\nNot scored:\n${notScored.join("\n")}` : ""}`);
console.log(`Saved to ${saveRun("sop", { meta: { model, effort: v.effort, speed, concurrency: v.concurrency, ...took, repeat, costUsd: Number(budget.spent.toFixed(4)), ranAt: new Date().toISOString(), notScored }, tally, rows })}/\n`);
if (stopped) throw stopped;
