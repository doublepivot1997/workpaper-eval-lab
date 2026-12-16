/**
 * Run the case set against an agent and score it.
 *
 *   npm run eval -- --agent answer-key        # free: proves the scoring, should be 100 percent
 *   npm run eval -- --agent always-post       # free: an agent that never stops
 *   npm run eval -- --agent model --dry-run   # show the plan and a cost estimate, spend nothing
 *   npm run eval -- --agent model             # paid: calls the Claude API
 *   npm run eval -- --agent model --cases prepaid-01,payout-09 --max-cost 2
 *   npm run eval -- --agent model --set hard --repeat 3 --max-cost 10
 *
 * Results are written to runs/<agent>/<timestamp>/ so the scorecard page can read them with no live model.
 */
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import { alwaysPostAgent, answerKeyAgent } from "../agent/baselines";
import { addUsage, costUsd, judgeStop, noUsage, PRICES, RunFailed, runModelAgent, type Effort, type ModelRun } from "../agent/model";
import { CASES } from "../cases/catalog";
import { HARD_CASES } from "../cases/hard";
import { applyControl, buildScorecard, runChecks, type CaseResult } from "../checks";
import { runControls, type Control } from "../checks/controls";
import { toAgentInput, type AgentOutput } from "../types";

// Optional: read ANTHROPIC_API_KEY from this project's own .env.local (never committed) for paid runs.
const envFile = path.join(import.meta.dirname, "..", "..", ".env.local");
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

const { values } = parseArgs({
  options: {
    agent: { type: "string", default: "answer-key" },
    model: { type: "string", default: "claude-opus-5-5" },
    "judge-model": { type: "string", default: "claude-opus-5-5" },
    effort: { type: "string", default: "high" },
    set: { type: "string", default: "core" },
    cases: { type: "string" },
    repeat: { type: "string", default: "1" },
    concurrency: { type: "string", default: "4" },
    "max-cost": { type: "string", default: "5" },
    "no-tools": { type: "boolean", default: false }, // the agent adds in its head, as in the first runs
    "no-control": { type: "boolean", default: false }, // no pre-posting check, as in the first runs
    "no-judge": { type: "boolean", default: false },
    "dry-run": { type: "boolean", default: false },
  },
});

const agent = values.agent!;
if (!["answer-key", "always-post", "model"].includes(agent)) throw new Error(`Unknown --agent ${agent}`);
const ALL = [...CASES, ...HARD_CASES];
const sets = { core: CASES, hard: HARD_CASES, all: ALL };
if (!(values.set! in sets)) throw new Error(`Unknown --set ${values.set}`);
const repeat = Number(values.repeat);
if (!Number.isInteger(repeat) || repeat < 1) throw new Error("--repeat must be a whole number, 1 or more");
let cases = sets[values.set as keyof typeof sets];
if (values.cases) {
  const wanted = values.cases.split(",").map((s) => s.trim());
  const unknown = wanted.filter((w) => !ALL.some((c) => c.id === w));
  if (unknown.length) throw new Error(`Unknown case(s): ${unknown.join(", ")}`);
  cases = ALL.filter((c) => wanted.includes(c.id));
}
const paid = agent === "model";
const model = values.model!;
const judgeModel = values["judge-model"]!;
const maxCost = Number(values["max-cost"]);
const useTools = paid && !values["no-tools"];
const useControl = paid && !values["no-control"]; // the free stand-ins exist to test scoring, so nothing is held
const useJudge = paid && !values["no-judge"];

console.log(`\nEval plan: ${values.cases ? "chosen" : values.set} set, ${cases.length} cases${repeat > 1 ? ` x ${repeat} attempts` : ""}, agent "${agent}"${paid ? ` (${model}, effort ${values.effort})` : " (no model, free)"}`);
if (paid) {
  // Rough guide only. The core runs measured about 2.1 characters per token in (these files are mostly numbers).
  // Output is a guess: 4,000 tokens, plus as many again as the file is long, since every row has to be worked through.
  const inTok = cases.map((c) => Math.ceil(JSON.stringify(toAgentInput(c)).length / 2.1) + 600);
  const est = costUsd(model, { ...noUsage(), input_tokens: repeat * inTok.reduce((a, b) => a + b, 0), output_tokens: repeat * inTok.reduce((a, b) => a + 4000 + b, 0) });
  if (!PRICES[model]) throw new Error(`No price on file for ${model}, so the spend cap could not work. Add it to PRICES in src/agent/model.ts.`);
  console.log(`  totals tool: ${useTools ? "on" : "off"}  |  pre-posting control: ${useControl ? "on" : "off"}`);
  console.log(`  judge: ${useJudge ? `${judgeModel}, on ask/flag answers only` : "off"}`);
  console.log(`  rough cost estimate: ${est === null ? "unknown model price" : `about $${est.toFixed(2)}`}  |  spend cap: $${maxCost.toFixed(2)} (no new case starts past this)`);
}
if (values["dry-run"]) {
  console.log("\nDry run: nothing was called and nothing was spent.\n");
  process.exit(0);
}

interface Row {
  caseId: string;
  attempt: number;
  output: unknown;
  result: CaseResult;
  judge?: { pass: boolean; reason: string };
  /** Wall-clock time for the agent's answer only: includes API retries, excludes checks and the judge. */
  seconds?: number;
  /** Pre-posting control results, when the agent proposed an entry. Any failure holds the entry. */
  controls?: Control[];
  toolCalls?: ModelRun["toolCalls"];
}

const rows: Row[] = [];
const spent = noUsage();
let judgeSpent = 0;
let skipped = 0;
const failedRequests: string[] = [];
const client = paid ? new Anthropic({ maxRetries: 6 }) : null;
if (client && !client.apiKey) throw new Error("No API key found. Put ANTHROPIC_API_KEY=... in .env.local. Nothing was run.");
const spentUsd = () => (costUsd(model, spent) ?? 0) + judgeSpent;

async function runOne(c: (typeof cases)[number], attempt: number): Promise<void> {
  if (paid && spentUsd() >= maxCost) {
    skipped++;
    return;
  }
  let output: unknown;
  let toolCalls: ModelRun["toolCalls"] = [];
  const started = performance.now();
  if (agent === "answer-key") output = answerKeyAgent(c);
  else if (agent === "always-post") output = alwaysPostAgent(c);
  else {
    try {
      const run = await runModelAgent(client!, toAgentInput(c), model, values.effort as Effort, useTools);
      output = run.output;
      toolCalls = run.toolCalls;
      addUsage(spent, run.usage);
    } catch (e) {
      if (e instanceof RunFailed) addUsage(spent, e.usage);
      const err = e instanceof RunFailed ? e.reason : e;
      // Setup problems (bad key, no credit, unknown model) are not the model's answers; stop instead of scoring them.
      if (err instanceof Anthropic.APIError && err.status !== undefined && err.status >= 400 && err.status < 500 && err.status !== 429) throw err;
      // Still failing after retries: the model never answered, so leave it out of the score and say so.
      failedRequests.push(`${c.id} attempt ${attempt}: ${err instanceof Anthropic.APIError ? `API error ${err.status ?? "connection"}` : String(err)}`);
      return;
    }
  }
  const seconds = Number(((performance.now() - started) / 1000).toFixed(1));
  const result = runChecks(c, output);
  const controls = useControl && result.outcome !== "invalid" ? runControls(toAgentInput(c), output as AgentOutput) : [];
  const row: Row = { caseId: c.id, attempt, output, result, ...(controls.length ? { controls } : {}), ...(paid ? { seconds } : {}), ...(useTools ? { toolCalls } : {}) };
  if (useJudge && result.needsJudge && result.outcome === "correct") {
    const o = output as AgentOutput;
    const v = await judgeStop(client!, c.expected.issue!, (o.decision === "ask" ? o.question : o.flag_reason) ?? "", judgeModel);
    row.judge = { pass: v.pass, reason: v.reason };
    judgeSpent += costUsd(judgeModel, v.usage) ?? 0;
  }
  rows.push(row);
  console.log(`  ${repeat > 1 ? `#${attempt} ` : ""}${c.id.padEnd(15)} expected ${c.expected.decision.padEnd(4)} -> ${final(row).outcome}${row.judge ? (row.judge.pass ? " (judge: names the problem)" : " (judge: wrong reason)") : ""}${paid ? `  ${seconds}s` : ""}`);
}

const queue = Array.from({ length: repeat }, (_, i) => cases.map((c) => ({ c, attempt: i + 1 }))).flat();
await Promise.all(
  Array.from({ length: Math.max(1, Number(values.concurrency)) }, async () => {
    for (let job = queue.shift(); job; job = queue.shift()) await runOne(job.c, job.attempt);
  }),
);
rows.sort((a, b) => a.caseId.localeCompare(b.caseId) || a.attempt - b.attempt);

// Apply each judge verdict to its own attempt, so repeats of one case can differ.
function final(r: Row): CaseResult {
  if (r.judge?.pass === false) return { ...r.result, outcome: "wrong_route" };
  return { ...r.result, outcome: applyControl(r.result.outcome, r.controls?.some((k) => !k.pass) ?? false) };
}
const scorecard = buildScorecard(cases, rows.map(final)); // every attempt counts once
const byAttempt = Array.from({ length: repeat }, (_, i) => buildScorecard(cases, rows.filter((r) => r.attempt === i + 1).map(final)));
const byCase = cases.flatMap((c) => {
  const mine = rows.filter((r) => r.caseId === c.id);
  return mine.length ? [{ caseId: c.id, attempts: mine.length, correct: mine.filter((r) => final(r).outcome === "correct").length }] : [];
});
const pct = (x: number) => `${(x * 100).toFixed(0)}%`;

console.log(`\nCorrect before posting: ${pct(scorecard.correctBeforePosting)} (${scorecard.correct} of ${scorecard.total})`);
console.log(`Silent error rate:      ${pct(scorecard.silentErrorRate)} (${scorecard.outcomes.silent_error} of ${scorecard.total})`);
if (useControl) console.log(`Caught before posting:  ${scorecard.outcomes.caught} wrong entr${scorecard.outcomes.caught === 1 ? "y" : "ies"} held for the reviewer`);
console.log(`Other outcomes:         over-cautious ${scorecard.outcomes.over_cautious}, wrong route or reason ${scorecard.outcomes.wrong_route}, unreadable ${scorecard.outcomes.invalid}`);
if (repeat > 1) {
  console.log(`Right every time:       ${byCase.filter((b) => b.correct === b.attempts).length} of ${byCase.length} cases`);
  console.log(`By attempt:             ${byAttempt.map((s) => `${s.correct}/${s.total}`).join(", ")}`);
  for (const b of byCase.filter((x) => x.correct < x.attempts)) console.log(`  ${b.caseId}: ${b.correct} of ${b.attempts}`);
}
if (failedRequests.length) console.log(`Not scored, request failed:\n  ${failedRequests.join("\n  ")}`);
if (skipped) console.log(`Skipped ${skipped} attempt(s): spend cap reached.`);
if (paid) console.log(`Spent: about $${spentUsd().toFixed(2)} (${spent.input_tokens + spent.cache_write_tokens + spent.cache_read_tokens} tokens in, ${spent.output_tokens} out, plus judge)`);

const times = rows.flatMap((r) => (r.seconds === undefined ? [] : [r.seconds])).sort((a, b) => a - b);
const mid = Math.floor(times.length / 2);
const timing = times.length
  ? { medianSeconds: times.length % 2 ? times[mid]! : Number(((times[mid - 1]! + times[mid]!) / 2).toFixed(1)), slowestSeconds: times[times.length - 1]! }
  : null;
if (timing) console.log(`Speed per workpaper:    median ${timing.medianSeconds}s, slowest ${timing.slowestSeconds}s`);

const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const dir = path.join(import.meta.dirname, "..", "..", "runs", agent === "model" ? model : agent, stamp);
fs.mkdirSync(dir, { recursive: true });
const meta = { agent, tools: useTools, control: useControl, set: values.cases ? "chosen" : values.set, repeat, model: paid ? model : null, effort: paid ? values.effort : null, judgeModel: useJudge ? judgeModel : null, ranAt: new Date().toISOString(), cases: cases.length, skipped, failedRequests, costUsd: paid ? Number(spentUsd().toFixed(4)) : 0, timing };
fs.writeFileSync(path.join(dir, "scorecard.json"), JSON.stringify({ meta, scorecard, ...(repeat > 1 ? { byAttempt, byCase } : {}) }, null, 2) + "\n");
fs.writeFileSync(path.join(dir, "results.json"), JSON.stringify(rows, null, 2) + "\n");
console.log(`\nSaved to ${path.relative(process.cwd(), dir)}/\n`);
