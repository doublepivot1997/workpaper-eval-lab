/**
 * Six months in a row on the agent's own books.
 *
 *   npm run chain                          # plan only, spends nothing
 *   npm run chain -- --run --repeat 3 --max-cost 8
 */
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import { costUsd, noUsage, type Effort } from "../agent/model";
import { CHAIN } from "../close/chain";
import { modelAsk, runChain, type ChainRun } from "../close/chain-run";

const root = path.join(import.meta.dirname, "..", "..");
const { values: v } = parseArgs({ options: { run: { type: "boolean", default: false }, repeat: { type: "string", default: "1" }, effort: { type: "string", default: "high" }, model: { type: "string", default: "claude-opus-5-5" }, "max-cost": { type: "string", default: "5" }, resume: { type: "string" } } });
const before: { meta: { model: string; effort: string; costUsd: number }; runs: ChainRun[] } | undefined = v.resume ? JSON.parse(fs.readFileSync(path.join(v.resume, "results.json"), "utf8")) : undefined;
if (before && (before.meta.model !== v.model || before.meta.effort !== v.effort)) throw new Error("A resumed run must use the same model and effort");
const repeat = before?.runs.length ?? Number(v.repeat), maxCost = Number(v["max-cost"]), months = CHAIN.months.length;
const left = repeat * months - (before?.runs.reduce((a, r) => a + r.months.length, 0) ?? 0);
// The 12 single-month cases cost $0.25 each. These files are similar, with a longer answer.
console.log(`\n${repeat} run(s) of ${months} months, ${v.model}, effort ${v.effort}. ${left} months left to run. Rough cost $${(left * 0.19).toFixed(2)} to $${(left * 0.42).toFixed(2)}; stops at $${maxCost.toFixed(2)}.`);
if (!v.run) { console.log("Nothing was called or spent. Add --run to start.\n"); process.exit(0); }
const env = path.join(root, ".env.local");
if (fs.existsSync(env)) process.loadEnvFile(env);
const client = new Anthropic({ maxRetries: 6 });
const spent = noUsage();
const usd = () => costUsd(v.model!, spent) ?? 0;
const guard = () => { if (usd() >= maxCost) throw new Error("Spend cap reached"); };
const runs: ChainRun[] = await Promise.all(Array.from({ length: repeat }, (_, n) =>
  runChain(modelAsk(client, v.model!, v.effort as Effort, spent, guard), (m) => console.log(`run ${n + 1}  ${m.period}  ${m.right ? "right" : "WRONG"}  ${m.seconds}s  ${JSON.stringify(m.wrong)} ${m.wrongLots.join(",")}${m.openReported === false ? " open item dropped" : ""}${m.sentBack.length ? " (sent back once)" : ""}`), before?.runs[n]?.months)));
const dir = path.join(root, "runs", "chain", new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19));
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, "results.json"), JSON.stringify({ meta: { model: v.model, effort: v.effort, repeat, costUsd: Number((usd() + (before?.meta.costUsd ?? 0)).toFixed(4)), ...(v.resume ? { resumedFrom: v.resume } : {}), ranAt: new Date().toISOString() }, runs }, null, 2) + "\n");
for (const [n, r] of runs.entries()) console.log(`run ${n + 1}: ${r.months.filter((m) => m.right).length} of ${months} months right${r.stopped ? `, stopped at ${r.stopped}` : ""}`);
console.log(`Spent about $${usd().toFixed(2)}. Saved to ${path.relative(root, dir)}/\n`);
