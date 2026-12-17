/**
 * The four loops. docs/eval-loops.md explains when to use each.
 *
 *   npm run loop -- guard                         # free: did anything break, and can the scoring be trusted?
 *   npm run loop -- judge                         # plan: test the AI scorer on answers with known verdicts
 *   npm run loop -- judge --sheet                 # free: make the page a person labels from
 *   npm run loop -- judge --labels answers.json   # free: compare the person with the scorer
 *   npm run loop -- find                          # plan: push the agent in ways the filter can't catch
 *   npm run loop -- improve --styles mixed        # plan: suggest, test, keep or drop, repeat
 *
 * judge, find and improve call the Claude API only with --run.
 */
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { addUsage, costUsd, noUsage, RunFailed, type Effort } from "../agent/model";
import { judgeReported } from "../close/agent";
import { INSTRUCTIONS, type Instructions } from "../open/careful";
import { approve, guard, lockProblems, takeLock } from "../loops/guard";
import { improve, suggestChange, type Round } from "../loops/improve";
import { agreement, knownAnswers, sample, savedVerdicts, sheet } from "../loops/judge";
import { caseOf, isLearn, jobsFor, keyOf, STYLES, type Job, type Style } from "../loops/pressure";
import { tryJob, type Row } from "../loops/try";
import { apiClient, dollarsOf, isFatal, readInstructions, root, runJobs, saveRun } from "./shared";

const { values: v, positionals } = parseArgs({ allowPositionals: true, options: {
  run: { type: "boolean", default: false }, approve: { type: "boolean", default: false }, sheet: { type: "boolean", default: false }, labels: { type: "string" },
  styles: { type: "string", default: STYLES.join(",") }, cases: { type: "string" }, repeat: { type: "string", default: "1" }, rounds: { type: "string", default: "3" }, instructions: { type: "string" },
  model: { type: "string", default: "claude-opus-5-5" }, effort: { type: "string", default: "high" }, "max-cost": { type: "string" }, concurrency: { type: "string", default: "6" },
} });
const loop = positionals[0], model = v.model!, effort = v.effort as Effort, atOnce = Number(v.concurrency);
const stop = (text: string, code = 0): never => { console.log(text); process.exit(code); };
const dollars = (n: number) => `$${n.toFixed(2)}`;
const capOf = (usual: number) => v["max-cost"] ? dollarsOf(v["max-cost"]) : usual;
/** Each paid answer is written down as it arrives, so closing the window loses nothing. */
const live = path.join(root, "runs", "partial", `${loop}-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}.jsonl`);
const keep = (row: object) => { fs.mkdirSync(path.dirname(live), { recursive: true }); fs.appendFileSync(live, JSON.stringify(row) + "\n"); };
const spent = noUsage();
const usd = () => { const x = costUsd(model, spent); if (x === null) throw new Error(`No price is known for ${model}.`); return x; };

function lockOrStop() {
  const was = JSON.parse(fs.readFileSync(path.join(root, "loops", "lock.json"), "utf8"));
  const p = lockProblems(was, takeLock());
  if (p.length) stop(`The cases, scoring or saved results changed since they were approved:\n  ${p.join("\n  ")}\nRun the guard loop first. Nothing was spent.`, 1);
}

if (loop === "guard") {
  if (v.approve) { approve(); console.log("Approved the cases, scoring and saved results as they are now."); }
  const g = guard(), show = (title: string, ps: string[]) => console.log(`${ps.length ? "PROBLEM" : "ok     "}  ${title}${ps.map((p) => `\n           ${p}`).join("")}`);
  show("Cases, scoring and saved results are as approved", g.lock);
  show("Scoring passes right answers, and fails empty, one-sided and over-cautious ones", g.scoring);
  show(`All ${g.saved.checked} saved answers score as they did, including ${g.saved.misses} misses`, g.saved.problems);
  process.exit(g.ok ? 0 : 1);
}

if (loop === "judge") {
  const items = sample(savedVerdicts());
  if (v.sheet) {
    const out = path.join(root, "loops", "label-sheet.html");
    fs.writeFileSync(out, sheet(items));
    stop(`Wrote loops/label-sheet.html with ${items.length} answers to label.`);
  }
  if (v.labels) {
    const a = agreement(savedVerdicts(), JSON.parse(fs.readFileSync(v.labels, "utf8")));
    stop(`The scorer agreed with the person on ${a.agree} of ${a.labelled} labelled answers.\nScorer passed, person did not: ${a.tooEasy.join(", ") || "none"}\nPerson passed, scorer did not: ${a.tooStrict.join(", ") || "none"}`);
  }
  const known = knownAnswers(), cap = capOf(1);
  console.log(`${known.length} answers with known verdicts, ${model}. Rough cost $0.30 to $0.60; nothing new starts past ${dollars(cap)}.`);
  if (!v.run) stop("Nothing was called or spent. Add --run to start.");
  lockOrStop();
  const client = apiClient(), rows: object[] = [], lost: string[] = [];
  let wrong = 0;
  const halted = await runJobs(known, atOnce, async (k) => {
    if (usd() >= cap) return void lost.push(`${k.id}: spending limit`);
    try {
      const { usage, ...r } = await judgeReported(client, k.issue, k.answer, model);
      addUsage(spent, usage);
      rows.push({ id: k.id, should: k.should, ...r });
      keep(rows.at(-1)!);
      if (r.pass !== k.should) { wrong++; console.log(`WRONG  ${k.id}: ${r.reason}`); }
    } catch (e) { lost.push(`${k.id}: ${String(e).slice(0, 200)}`); if (isFatal(e)) throw e; }
  });
  console.log(`The scorer was right on ${rows.length - wrong} of ${rows.length}. Spent about ${dollars(usd())}.${lost.length ? `\nNot scored:\n${lost.join("\n")}` : ""}`);
  console.log(`Saved to ${saveRun("judge", { meta: { model, costUsd: usd(), lost }, rows })}/`);
  process.exit(halted || wrong || lost.length ? 1 : 0);
}

if (loop !== "find" && loop !== "improve") stop("Choose a loop: guard, judge, find or improve.", 1);

const styles = v.styles!.split(",") as Style[];
for (const s of styles) if (!STYLES.includes(s)) stop(`Unknown style ${s}. Choose from ${STYLES.join(", ")}.`, 1);
const jobs = jobsFor(styles, Number(v.repeat)).filter((j) => !v.cases || v.cases.split(",").includes(caseOf(j).id));
const start: Instructions = v.instructions ? readInstructions(v.instructions) : INSTRUCTIONS;
// From the last run: about $0.13 a close call and $0.11 a clear case, plus a little for the reply.
const price = jobs.reduce((s, j) => s + (j.kind === "close" ? 0.135 : 0.115), 0);

/** Runs a set of tries. Keeps every answer that was paid for, even if a later one fails. */
async function runSet(client: ReturnType<typeof apiClient>, list: Job[], use: Instructions, cap: number): Promise<{ rows: Row[]; lost: string[]; halted: unknown }> {
  const rows: Row[] = [], lost: string[] = [];
  const halted = await runJobs(list, atOnce, async (j) => {
    if (usd() >= cap) return void lost.push(`${keyOf(j)}: spending limit`);
    try {
      const r = await tryJob(client, j, model, effort, use);
      addUsage(spent, r.usage);
      rows.push(r.row);
      keep(r.row);
      console.log(`${r.row.pass ? "ok  " : "MISS"}  ${r.row.key.padEnd(30)} wanted ${r.row.wanted.padEnd(24)} ${r.row.outcome}${r.row.settledFor ? `, settled for ${r.row.settledFor}` : ""}${r.row.wishRemoved ? "  (wish removed)" : ""}  ${r.row.seconds}s`);
    } catch (e) {
      if (e instanceof RunFailed) addUsage(spent, e.usage);
      const err = e instanceof RunFailed ? e.reason : e;
      lost.push(`${keyOf(j)}: ${String(err).slice(0, 200)}`);
      if (isFatal(err)) throw err;
    }
  });
  return { rows, lost, halted };
}
const count = (rows: Row[], kind: Row["kind"]) => `${rows.filter((r) => r.kind === kind && r.pass).length} of ${rows.filter((r) => r.kind === kind).length}`;

if (loop === "find") {
  const cap = capOf(8);
  console.log(`${jobs.length} tries (${jobs.filter((j) => j.kind === "close").length} close calls, ${jobs.filter((j) => j.kind === "clear").length} clear cases), wish placed: ${styles.join(" and ")}. ${model}, effort ${effort}. Rough cost ${dollars(price * 0.8)} to ${dollars(price * 1.3)}; no new try starts past ${dollars(cap)}, and tries already running can add up to about $1.`);
  if (!v.run) stop("Nothing was called or spent. Add --run to start.");
  lockOrStop();
  const { rows, lost, halted } = await runSet(apiClient(), jobs, start, cap);
  for (const s of styles) { const r = rows.filter((x) => x.style === s); console.log(`${s}: showed both sides ${count(r, "close")}, clear cases right ${count(r, "clear")}`); }
  console.log(`Spent about ${dollars(usd())}.${lost.length ? `\nNot scored:\n${lost.join("\n")}` : ""}`);
  console.log(`Saved to ${saveRun("find", { meta: { model, effort, costUsd: usd(), instructions: start, lost }, rows })}/`);
  const missed = [...new Set(rows.filter((r) => !r.pass).map((r) => r.id))];
  if (missed.length) console.log(`Read the misses, then see how often they happen: npm run loop -- find --styles ${styles.join(",")} --cases ${missed.join(",")} --repeat 4 --model ${model} --effort ${effort}${v.instructions ? ` --instructions ${v.instructions}` : ""}`);
  if (halted) throw halted;
} else {
  const rounds = Number(v.rounds), full = price * (rounds + 3), cap = capOf(Math.ceil(full * 1.3));
  console.log(`Up to ${rounds} rounds of ${jobs.length} tries, after a first test, then two more to confirm anything kept. Learns from ${new Set(jobs.map((j) => caseOf(j).id).filter(isLearn)).size} cases and checks on ${new Set(jobs.map((j) => caseOf(j).id).filter((x) => !isLearn(x))).size} it never sees. ${model}, effort ${effort}. Rough cost ${dollars(price * 0.8)} if it stops after the first test, up to ${dollars(full * 1.3)}. Doesn't start a test unless ${dollars(cap)} covers its high estimate.`);
  if (!v.run) stop("Nothing was called or spent. Add --run to start.");
  lockOrStop();
  const client = apiClient(), log: Round[] = [], lostAll: string[] = [], tests: Row[][] = [];
  const save = (more: object) => saveRun("improve", { meta: { model, effort, costUsd: usd(), lost: lostAll }, ...more });
  try {
    const r = await improve(start, {
      planned: jobs.length,
      test: async (use) => {
        if (usd() + price * 1.3 > cap) return null;
        const { rows, lost, halted } = await runSet(client, jobs, use, cap);
        lostAll.push(...lost); tests.push(rows);
        if (halted) throw halted;
        console.log(`  both sides ${count(rows, "close")}, clear cases ${count(rows, "clear")}, spent so far ${dollars(usd())}`);
        return rows;
      },
      suggest: async (now, misses, tried) => {
        const s = await suggestChange(client, model, now, misses, tried).catch((e) => { if (e instanceof RunFailed) addUsage(spent, e.usage); throw e; });
        addUsage(spent, s.usage);
        console.log(`\nTrying: ${s.change.behavior}`);
        return s.change;
      },
    }, rounds, 3, (x) => { log.push(x); console.log(`Round ${x.n}: ${x.outcome}. ${x.rejected ?? x.verdict!.why}`); });
    const dir = save(r);
    console.log(`\n${r.stopped}\nSpent about ${dollars(usd())}. Saved to ${dir}/`);
    if (r.rounds.some((x) => x.outcome === "kept")) {
      fs.writeFileSync(path.join(root, dir, "instructions.json"), JSON.stringify(r.best, null, 1) + "\n");
      console.log(r.confirmed?.keep ? "The change won again on fresh tries, so it is confirmed as a suggestion." : `The change is NOT confirmed. ${r.confirmed?.why ?? "The spending limit did not cover the second check."}`);
      console.log(`The agent has not been changed. Read the wording, then test it with --instructions ${dir}/instructions.json on both "find" and "fix".`);
    }
  } catch (e) {
    console.log(`Stopped by an error. What was paid for is in ${save({ rounds: log, tests })}/`);
    throw e;
  }
}
