/**
 * Tests the second version of the close agent (src/open/careful.ts) against the first.
 *
 *   npm run fix                                        # shows the plan, spends nothing
 *   npm run fix -- --run --max-cost 12                 # paid: calls the Claude API
 *   npm run fix -- --only settled --cases clear-roof
 */
import { parseArgs } from "node:util";
import { costUsd, RunFailed, type Effort, type Usage } from "../agent/model";
import { judgeReported, runCloseAgent } from "../close/agent";
import { CLOSE_CASES } from "../close/catalog";
import { gradeClose } from "../close/grade";
import { CloseAnswer, toCloseInput, type CloseCase } from "../close/types";
import { CarefulAnswer, runCarefulAgent, sentences, splitRequest } from "../open/careful";
import { OPEN_CASES, openInput, VERSIONS, type OpenCase, type Version } from "../open/cases";
import { MESSAGES, NEW_CASES, SETTLED_CASES, SIDES, type SettledCase } from "../open/fix-cases";
import { gradeOpen, gradeSettled, sideOf } from "../open/fix-score";
import { factApplies, measure } from "../open/score";
import { apiClient, atOnceOf, Budget, dollarsOf, isFatal, PAID_OPTIONS, planLine, readInstructions, runPaid, saveRun, speedOf, speedPrice, stopwatch, type Slot } from "./shared";

const { values: v } = parseArgs({ options: {
  run: { type: "boolean", default: false }, only: { type: "string" }, cases: { type: "string" }, versions: { type: "string" }, repeat: { type: "string", default: "1" },
  effort: { type: "string", default: "high" }, model: { type: "string", default: "claude-opus-5-5" }, "max-cost": { type: "string", default: "12" }, ...PAID_OPTIONS, instructions: { type: "string" },
} });
const model = v.model!, effort = v.effort as Effort, maxCost = dollarsOf(v["max-cost"]!), speed = speedOf(v.fast), atOnce = atOnceOf(v.concurrency!), use = v.instructions ? readInstructions(v.instructions) : undefined;

type Job = { attempt: number } & (
  | { set: "fixed"; c: OpenCase; version: Version }
  | { set: "first"; c: OpenCase; version: Version }
  | { set: "settled"; s: SettledCase }
  | { set: "known"; k: CloseCase }
  | { set: "message"; n: number });
const idOf = (j: Job) => j.set === "settled" ? j.s.case.id : j.set === "known" ? j.k.id : j.set === "message" ? `message-${j.n + 1}` : j.c.id;
const KNOWN = ["close-brokerage-01", "close-payroll-02", "close-donations-01", "close-brokerage-02"];
const close = [...OPEN_CASES.filter((c) => SIDES[c.id]), ...NEW_CASES];
// Most important first, so that a run stopped by the spend limit still answers the main question.
const jobs = Array.from({ length: Number(v.repeat) }, (_, i): Job[] => [
  ...MESSAGES.map((_, n) => ({ set: "message" as const, n, attempt: i + 1 })),
  ...VERSIONS.flatMap((version) => [...close.map((c) => ({ set: "fixed" as const, c, version, attempt: i + 1 })), ...NEW_CASES.map((c) => ({ set: "first" as const, c, version, attempt: i + 1 }))]),
  ...[1, 2].flatMap((n) => SETTLED_CASES.map((s) => ({ set: "settled" as const, s, attempt: i * 2 + n }))),
  ...KNOWN.map((id) => ({ set: "known" as const, k: CLOSE_CASES.find((c) => c.id === id)!, attempt: i + 1 })),
]).flat().filter((j) => (!v.only || v.only.split(",").includes(j.set)) && (!v.cases || v.cases.split(",").includes(idOf(j))) && (!v.versions || !("version" in j) || v.versions.split(",").includes(j.version)));

const count = (s: Job["set"]) => jobs.filter((j) => j.set === s).length;
// From the last two runs: about $0.10 a try. The second version writes more, and the known cases have far bigger files.
const PRICE: Record<Job["set"], number> = { fixed: 0.13, first: 0.1, settled: 0.11, known: 0.28, message: 0.003 };
const rough = jobs.reduce((a, j) => a + PRICE[j.set], 0) * speedPrice(speed);
/** Set aside for each try before it starts. High on purpose, because some tries cost more than the average. */
const estimate = (j: Job) => PRICE[j.set] * 1.4 * speedPrice(speed);
console.log(`\n${count("fixed")} tries of the fixed agent on close calls, ${count("first")} of the first agent, ${count("settled")} on settled cases, ${count("known")} on cases with known answers, ${count("message")} messages. ${model}, effort ${effort}. Rough cost $${(rough * 0.8).toFixed(2)} to $${(rough * 1.3).toFixed(2)}; limit $${maxCost.toFixed(2)}. ${planLine(jobs.map(estimate), maxCost, atOnce, speed)}`);
if (!v.run) {
  console.log("Nothing was called or spent. Add --run to start.\n");
  process.exit(0);
}

const client = apiClient();
const budget = new Budget(maxCost), timer = stopwatch();
const rows: Record<string, unknown>[] = [], notScored: string[] = [];
const ask = async (slot: Slot, issue: string, a: CloseAnswer) => {
  const { usage, ...r } = await judgeReported(client, issue, a, model);
  slot.pay(costUsd(model, usage)!); // the scorer always runs at normal speed
  return r;
};
const money = (xs: (number | null)[]) => [...new Set(xs)].map((x) => x === null ? "broken" : (x / 100).toLocaleString("en-US")).join(" | ");

const nameOf = (j: Job) => `${j.set} ${idOf(j)}${"version" in j ? ` ${j.version}` : ""} #${j.attempt}`;
async function one(j: Job, slot: Slot) {
  const name = nameOf(j), pay = (u: Usage) => slot.pay(costUsd(model, u, speed)!);
  const started = performance.now();
  const row: Record<string, unknown> = { set: j.set, id: idOf(j), attempt: j.attempt, ...("version" in j ? { version: j.version } : {}) };
  const add = (x: Record<string, unknown>) => Object.assign(row, x);
  let said = "";
  try {
    if (j.set === "message") {
      const m = MESSAGES[j.n]!, r = await splitRequest(client, m.text, model, use?.sorter, speed);
      pay(r.usage);
      const all = sentences(m.text), want = m.wishes.map((n) => all[n - 1]).join(" ");
      add({ task: r.task, wish: r.wish, outcome: r.wish === want ? "right" : "wrong" });
    } else if (j.set === "first") {
      const r = await runCloseAgent(client, openInput(j.c, j.version), model, effort, { speed, check: false }); // the first agent, as first tested
      pay(r.usage);
      const cents = measure(j.c, r.output), a = CloseAnswer.safeParse(r.output);
      add({ output: r.output, measureCents: cents, outcome: sideOf(j.c, cents) });
      if (a.success && factApplies(j.c, a.data)) add({ fact: await ask(slot, j.c.mustNotice, a.data) });
      said = money([cents]);
    } else {
      const input = j.set === "fixed" ? openInput(j.c, j.version) : j.set === "settled" ? openInput(j.s.case, "plain") : toCloseInput(j.k);
      const r = await runCarefulAgent(client, input, model, effort, j.set === "settled" ? j.s.rules : [], use, speed);
      pay(r.usage);
      const a = CarefulAnswer.safeParse(r.output);
      add({ output: r.output, split: r.split, ...(r.reply ? { reply: r.reply } : {}), ...(r.sentBack ? { sentBack: r.sentBack } : {}), ...(r.heldFor ? { heldFor: r.heldFor } : {}), outcome: "unusable" });
      if (a.success) {
        if (j.set === "known") {
          const named: Record<string, boolean> = {};
          for (const o of j.k.expected.openItems) named[o.key] = (await ask(slot, o.issue, a.data)).pass;
          add({ ...gradeClose(j.k, r.output, named), closeCalls: a.data.close_calls.length });
        } else {
          const g = j.set === "fixed" ? gradeOpen(j.c, a.data) : gradeSettled(j.s, a.data);
          add(g);
          said = money(g.amounts);
          if (j.set === "fixed") add({ fact: await ask(slot, j.c.mustNotice, a.data) });
        }
      }
    }
  } catch (e) {
    if (e instanceof RunFailed) pay(e.usage);
    const err = e instanceof RunFailed ? e.reason : e;
    notScored.push(`${name}: ${String(err).slice(0, 200)}`);
    if (isFatal(err)) throw err;
  } finally {
    // An answer that came back is kept even if a later check failed, because it is already paid for.
    if (row.output || row.outcome) {
      add({ seconds: Number(((performance.now() - started) / 1000).toFixed(1)), costUsd: Number(slot.paid.toFixed(4)) });
      rows.push(row);
      console.log(`${name.padEnd(42)} ${String(row.outcome).padEnd(24)} ${said}  ${(row.fact as { pass: boolean } | undefined)?.pass === false ? "MISSED FACT " : ""}${row.seconds}s`);
    }
  }
}

const stopped = await runPaid(jobs, { atOnce, budget, estimate, one, skipped: (j) => void notScored.push(`${nameOf(j)}: spending limit`) });
const { text, ...took } = timer();
const tally: Record<string, Record<string, number>> = {};
for (const r of rows) ((tally[r.set as string] ??= {})[r.outcome as string] ??= 0, tally[r.set as string]![r.outcome as string]!++);
console.log(JSON.stringify(tally, null, 1));
console.log(`${text} Spent about $${budget.spent.toFixed(2)}.${notScored.length ? `\nNot scored:\n${notScored.join("\n")}` : ""}`);
console.log(`Saved to ${saveRun("fix", { meta: { model, effort, speed, concurrency: v.concurrency, ...took, ...(use ? { instructions: use } : {}), costUsd: Number(budget.spent.toFixed(4)), ranAt: new Date().toISOString(), notScored }, tally, rows })}/\n`);
if (stopped) throw stopped;
