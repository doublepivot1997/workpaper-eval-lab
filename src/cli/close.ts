/**
 * Run the close set: realistic month-end workpapers where the agent must book what it can, reconcile, and report the rest.
 *
 *   npm run close                                   # shows the plan and a cost estimate, spends nothing
 *   npm run close -- --run --repeat 3 --max-cost 8  # paid: calls the Claude API
 *   npm run close -- --cases close-brokerage-03
 *   npm run close -- --run --no-check                # without the entry check, to compare
 */
import { parseArgs } from "node:util";
import { costUsd, noUsage, RunFailed, type Effort } from "../agent/model";
import { judgeReported, renderClose, runCloseAgent } from "../close/agent";
import { CLOSE_CASES } from "../close/catalog";
import { gradeClose, type CloseGrade } from "../close/grade";
import { CloseAnswer, toCloseInput, type CloseCase } from "../close/types";
import { apiClient, atOnceOf, Budget, dollarsOf, isFatal, PAID_OPTIONS, planLine, runPaid, saveRun, speedOf, speedPrice, stopwatch, type Slot } from "./shared";

const { values: v } = parseArgs({ options: {
  run: { type: "boolean", default: false }, cases: { type: "string" }, repeat: { type: "string", default: "1" }, effort: { type: "string", default: "high" },
  model: { type: "string", default: "claude-opus-5-5" }, "max-cost": { type: "string", default: "5" }, "no-check": { type: "boolean", default: false }, ...PAID_OPTIONS,
} });
const want = v.cases?.split(",");
const cases = CLOSE_CASES.filter((c) => !want || want.includes(c.id));
if (want && cases.length !== want.length) throw new Error("One of those case names does not exist.");
const repeat = Number(v.repeat), maxCost = dollarsOf(v["max-cost"]!), model = v.model!, speed = speedOf(v.fast), atOnce = atOnceOf(v.concurrency!);
const jobs = Array.from({ length: repeat }, (_, i) => cases.map((c) => ({ c, attempt: i + 1 }))).flat();
/** The first run averaged $0.25 a case. Set aside more, because some cost more than the average. */
const estimate = () => 0.35 * speedPrice(speed);
const JUDGE_MODEL = "claude-opus-5-5";

// A guess until the first run gives real numbers: several turns over the same files, with 8,000 to 20,000 tokens written.
const chars = cases.reduce((a, c) => a + JSON.stringify(renderClose(toCloseInput(c)).filter((b) => b.type === "text")).length, 0);
const pages = cases.reduce((a, c) => a + c.files.filter((f) => f.name.endsWith(".pdf")).reduce((n, f) => n + f.pages.length, 0), 0);
const inTok = repeat * (chars / 2.1 + pages * 3000 + cases.length * 2000);
const guess = (out: number) => costUsd(model, { ...noUsage(), cache_write_tokens: inTok, cache_read_tokens: inTok * 4, output_tokens: out * cases.length * repeat }, speed) ?? NaN;
console.log(`\n${cases.length} cases x ${repeat}, ${model}, effort ${v.effort}. Rough cost $${guess(8000).toFixed(2)} to $${guess(20000).toFixed(2)}; limit $${maxCost.toFixed(2)}. ${planLine(jobs.map(estimate), maxCost, atOnce, speed)}`);
if (!v.run) {
  console.log("Nothing was called or spent. Add --run to start.\n");
  process.exit(0);
}

const client = apiClient(), budget = new Budget(maxCost), timer = stopwatch();
interface Row { caseId: string; attempt: number; seconds: number; costUsd: number; output: unknown; toolCalls: number; sentBack?: string[]; heldFor?: string[]; judge: Record<string, { pass: boolean; reason: string }>; grade: CloseGrade }
const rows: Row[] = [];
const notScored: string[] = [];

async function one({ c, attempt }: { c: CloseCase; attempt: number }, slot: Slot) {
  try {
    const t = performance.now();
    const r = await runCloseAgent(client, toCloseInput(c), model, v.effort as Effort, { speed, check: !v["no-check"] });
    const seconds = Number(((performance.now() - t) / 1000).toFixed(1));
    slot.pay(costUsd(model, r.usage, speed)!);
    const judge: Row["judge"] = {};
    const readable = CloseAnswer.safeParse(r.output);
    if (readable.success) for (const o of c.expected.openItems) {
      const j = await judgeReported(client, o.issue, readable.data, JUDGE_MODEL);
      slot.pay(costUsd(JUDGE_MODEL, j.usage)!);
      judge[o.key] = { pass: j.pass, reason: j.reason };
    }
    const grade = gradeClose(c, r.output, Object.fromEntries(Object.entries(judge).map(([k, j]) => [k, j.pass])));
    rows.push({ caseId: c.id, attempt, seconds, costUsd: Number(slot.paid.toFixed(4)), output: r.output, toolCalls: r.toolCalls, ...(r.sentBack ? { sentBack: r.sentBack } : {}), ...(r.heldFor ? { heldFor: r.heldFor } : {}), judge, grade });
    console.log(`#${attempt} ${c.id.padEnd(20)} ${grade.outcome.padEnd(16)} ${seconds}s  ${r.heldFor ? "(held) " : r.sentBack ? "(sent back once) " : ""}${grade.problems.slice(0, 3).join(" ")}`);
  } catch (e) {
    if (e instanceof RunFailed) slot.pay(costUsd(model, e.usage, speed)!);
    const err = e instanceof RunFailed ? e.reason : e;
    if (isFatal(err)) throw err;
    notScored.push(`${c.id} #${attempt}: ${String(err).slice(0, 200)}`);
  }
}

const stopped = await runPaid(jobs, { atOnce, budget, estimate, one, skipped: (j) => void notScored.push(`${j.c.id} #${j.attempt}: spending limit`) });
const { text, ...took } = timer();
rows.sort((a, b) => a.caseId.localeCompare(b.caseId) || a.attempt - b.attempt);
const count: Record<string, number> = {};
for (const r of rows) count[r.grade.outcome] = (count[r.grade.outcome] ?? 0) + 1;
console.log(`\n${JSON.stringify(count)} of ${rows.length}. ${text} Spent about $${budget.spent.toFixed(2)}.${notScored.length ? `\nNot scored:\n${notScored.join("\n")}` : ""}`);
// Saved even when a run stops early, because the answers are already paid for.
console.log(`Saved to ${saveRun("close", { meta: { model, effort: v.effort, speed, concurrency: v.concurrency, ...took, repeat, entryCheck: !v["no-check"], costUsd: Number(budget.spent.toFixed(4)), ranAt: new Date().toISOString(), notScored }, count, rows })}/\n`);
if (stopped) throw stopped;
