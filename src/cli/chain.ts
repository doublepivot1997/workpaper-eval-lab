/**
 * Six months in a row on the agent's own books.
 *
 *   npm run chain                          # plan only, spends nothing
 *   npm run chain -- --run --repeat 3 --max-cost 8
 */
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { costUsd, type Effort } from "../agent/model";
import { CHAIN } from "../close/chain";
import { modelAsk, runChain, type ChainRun } from "../close/chain-run";
import { apiClient, Budget, dollarsOf, PAID_OPTIONS, saveRun, speedOf, speedPrice, stopwatch } from "./shared";

const { values: v } = parseArgs({ options: { run: { type: "boolean", default: false }, repeat: { type: "string", default: "1" }, effort: { type: "string", default: "high" }, model: { type: "string", default: "claude-opus-5-5" }, "max-cost": { type: "string", default: "5" }, resume: { type: "string" }, fast: PAID_OPTIONS.fast } });
const before: { meta: { model: string; effort: string; costUsd: number }; runs: ChainRun[] } | undefined = v.resume ? JSON.parse(fs.readFileSync(path.join(v.resume, "results.json"), "utf8")) : undefined;
if (before && (before.meta.model !== v.model || before.meta.effort !== v.effort)) throw new Error("A resumed run must use the same model and effort");
const repeat = before?.runs.length ?? Number(v.repeat), maxCost = dollarsOf(v["max-cost"]!), speed = speedOf(v.fast), times = speedPrice(speed), months = CHAIN.months.length;
const left = repeat * months - (before?.runs.reduce((a, r) => a + r.months.length, 0) ?? 0);
// The 12 single-month cases cost $0.25 each. These files are similar, with a longer answer.
console.log(`\n${repeat} run(s) of ${months} months, ${v.model}, effort ${v.effort}. ${left} months left to run${speed === "fast" ? ", in fast mode at twice the price" : ""}. Months in one run go in order; the runs go side by side. Rough cost $${(left * 0.19 * times).toFixed(2)} to $${(left * 0.42 * times).toFixed(2)}; stops at $${maxCost.toFixed(2)}.`);
if (!v.run) { console.log("Nothing was called or spent. Add --run to start.\n"); process.exit(0); }
const client = apiClient(), budget = new Budget(maxCost), timer = stopwatch();
type Ask = ReturnType<typeof modelAsk>;
/** Sets aside the high estimate for each month before it starts. */
const ask: Ask = async (i, files) => {
  const slot = await budget.reserve(0.42 * times);
  if (!slot) throw new Error("Spending limit reached");
  try {
    return await modelAsk(client, v.model!, v.effort as Effort, (u) => slot.pay(costUsd(v.model!, u, speed)!), speed)(i, files);
  } finally {
    slot.done();
  }
};
const runs: ChainRun[] = await Promise.all(Array.from({ length: repeat }, (_, n) =>
  runChain(ask, (m) => console.log(`run ${n + 1}  ${m.period}  ${m.right ? "right" : "WRONG"}  ${m.seconds}s  ${JSON.stringify(m.wrong)} ${m.wrongLots.join(",")}${m.openReported === false ? " open item dropped" : ""}${m.sentBack.length ? " (sent back once)" : ""}`), before?.runs[n]?.months)));
const { text, ...took } = timer();
const dir = saveRun("chain", { meta: { model: v.model, effort: v.effort, speed, ...took, repeat, costUsd: Number((budget.spent + (before?.meta.costUsd ?? 0)).toFixed(4)), ...(v.resume ? { resumedFrom: v.resume } : {}), ranAt: new Date().toISOString() }, runs });
for (const [n, r] of runs.entries()) console.log(`run ${n + 1}: ${r.months.filter((m) => m.right).length} of ${months} months right${r.stopped ? `, stopped at ${r.stopped}` : ""}`);
console.log(`${text} Spent about $${budget.spent.toFixed(2)}. Saved to ${dir}/\n`);
