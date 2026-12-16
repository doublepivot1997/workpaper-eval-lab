/**
 * Compare agent settings on speed, accuracy and cost, side by side in one run.
 *
 *   npm run speed -- --dry-run
 *   npm run speed -- --arms high,medium,low,medium+fast --max-cost 5
 *
 * An arm is an effort level, with "+fast" for fast mode. Every arm gets the same cases. Arms take turns on each
 * case, so a slow patch at the API hits all of them and a spend cap cuts them off evenly. The judge is not timed.
 */
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import { costUsd, judgeStop, RunFailed, runModelAgent, type Effort, type Speed, type Usage } from "../agent/model";
import { HARD_CASES } from "../cases/hard";
import { applyControl, runChecks, type Outcome } from "../checks";
import { runControls } from "../checks/controls";
import { toAgentInput, type AgentOutput } from "../types";

const root = path.join(import.meta.dirname, "..", "..");
const envFile = path.join(root, ".env.local");
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

const { values } = parseArgs({
  options: {
    arms: { type: "string", default: "high,medium,low,medium+fast" },
    model: { type: "string", default: "claude-opus-5-5" },
    concurrency: { type: "string", default: "4" },
    "max-cost": { type: "string", default: "5" },
    "dry-run": { type: "boolean", default: false },
  },
});
const model = values.model!;
const maxCost = Number(values["max-cost"]);
const arms = values.arms!.split(",").map((raw) => {
  const name = raw.trim();
  const [effort, mode] = name.split("+");
  if (!["low", "medium", "high", "xhigh", "max"].includes(effort!) || (mode && mode !== "fast")) throw new Error(`Unknown arm ${name}`);
  return { name, effort: effort as Effort, speed: (mode ?? "standard") as Speed };
});
console.log(`\nSpeed test: ${HARD_CASES.length} hard cases x ${arms.length} arms (${arms.map((a) => a.name).join(", ")}), ${model}, spend cap $${maxCost.toFixed(2)}`);
if (values["dry-run"]) {
  console.log("Dry run: nothing was called and nothing was spent.\n");
  process.exit(0);
}

const client = new Anthropic({ maxRetries: 6 });
if (!client.apiKey) throw new Error("No API key found. Put ANTHROPIC_API_KEY=... in .env.local. Nothing was run.");

interface Row {
  arm: string;
  caseId: string;
  outcome: Outcome;
  seconds: number;
  costUsd: number;
  usage: Usage;
  toolCalls: number;
  output: unknown;
  held: string[];
  judge?: { pass: boolean; reason: string };
}
const rows: Row[] = [];
const failures: string[] = [];
let spent = 0;
let skipped = 0;

// Rotate which arm goes first, so no arm always meets the same spot in the queue.
const queue = HARD_CASES.flatMap((c, i) => arms.map((_, j) => ({ c, arm: arms[(i + j) % arms.length]! })));

async function worker(): Promise<void> {
  for (let job = queue.shift(); job; job = queue.shift()) {
    const { c, arm } = job;
    if (spent >= maxCost) {
      skipped++;
      continue;
    }
    const input = toAgentInput(c);
    const started = performance.now();
    try {
      const run = await runModelAgent(client, input, model, arm.effort, true, arm.speed);
      const seconds = Number(((performance.now() - started) / 1000).toFixed(1));
      const cost = costUsd(model, run.usage, arm.speed)!;
      spent += cost;
      const result = runChecks(c, run.output);
      const held = result.outcome === "invalid" ? [] : runControls(input, run.output as AgentOutput).filter((k) => !k.pass).map((k) => k.id);
      let outcome = applyControl(result.outcome, held.length > 0);
      let judge: Row["judge"];
      if (result.needsJudge && outcome === "correct") {
        const o = run.output as AgentOutput;
        const v = await judgeStop(client, c.expected.issue!, (o.decision === "ask" ? o.question : o.flag_reason) ?? "", model);
        spent += costUsd(model, v.usage)!;
        judge = { pass: v.pass, reason: v.reason };
        if (!v.pass) outcome = "wrong_route";
      }
      rows.push({ arm: arm.name, caseId: c.id, outcome, seconds, costUsd: cost, usage: run.usage, toolCalls: run.toolCalls.length, output: run.output, held, ...(judge ? { judge } : {}) });
      console.log(`  ${arm.name.padEnd(12)} ${c.id.padEnd(15)} ${outcome.padEnd(13)} ${seconds}s`);
    } catch (e) {
      const err = e instanceof RunFailed ? e.reason : e;
      if (e instanceof RunFailed) spent += costUsd(model, e.usage, arm.speed)!;
      failures.push(`${arm.name} ${c.id}: ${err instanceof Anthropic.APIError ? `API error ${err.status ?? "connection"} ${err.message}` : String(err)}`);
      if (err instanceof Anthropic.AuthenticationError) throw err;
    }
  }
}
await Promise.all(Array.from({ length: Number(values.concurrency) }, worker));

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
// Compare times only on cases every arm finished.
const shared = HARD_CASES.map((c) => c.id).filter((id) => arms.every((a) => rows.some((r) => r.arm === a.name && r.caseId === id)));
const summary = arms.map((a) => {
  const mine = rows.filter((r) => r.arm === a.name);
  const times = mine.filter((r) => shared.includes(r.caseId)).map((r) => r.seconds);
  const count = (o: Outcome) => mine.filter((r) => r.outcome === o).length;
  return {
    arm: a.name,
    ran: mine.length,
    correct: count("correct"),
    silentErrors: count("silent_error"),
    caught: count("caught"),
    medianSeconds: times.length ? Number(median(times).toFixed(1)) : null,
    totalSeconds: Number(times.reduce((x, y) => x + y, 0).toFixed(1)),
    slowestSeconds: times.length ? Math.max(...times) : null,
    costUsd: Number(mine.reduce((x, r) => x + r.costUsd, 0).toFixed(3)),
    outputTokens: mine.reduce((x, r) => x + r.usage.output_tokens, 0),
  };
});
console.log(`\nTimes compared on ${shared.length} cases that every arm finished:`);
console.table(summary);
if (failures.length) console.log(`Not scored, request failed:\n  ${failures.join("\n  ")}`);
if (skipped) console.log(`Skipped ${skipped}: spend cap reached.`);
console.log(`Spent: about $${spent.toFixed(2)}, judge included`);

const dir = path.join(root, "runs", "speed", new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19));
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, "speed.json"), JSON.stringify({ model, ranAt: new Date().toISOString(), spentUsd: Number(spent.toFixed(4)), skipped, failures, sharedCases: shared, summary, rows }, null, 2) + "\n");
console.log(`Saved to ${path.relative(process.cwd(), dir)}/\n`);
