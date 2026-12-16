/**
 * Run the pre-posting control over answers already saved from model runs. Free: no model is called.
 *
 *   npm run replay
 *
 * Shows which past mistakes it would have held, and whether it would have held anything that was right.
 */
import fs from "node:fs";
import path from "node:path";
import { CASES } from "../cases/catalog";
import { HARD_CASES } from "../cases/hard";
import { runChecks } from "../checks";
import { runControls } from "../checks/controls";
import { toAgentInput, type AgentOutput } from "../types";

const ALL = [...CASES, ...HARD_CASES];
const runs = path.join(import.meta.dirname, "..", "..", "runs");
for (const model of fs.readdirSync(runs).filter((d) => d.startsWith("claude-"))) {
  for (const stamp of fs.readdirSync(path.join(runs, model)).sort()) {
    const rows = JSON.parse(fs.readFileSync(path.join(runs, model, stamp, "results.json"), "utf8")) as { caseId: string; output: AgentOutput }[];
    const held: string[] = [];
    const n = { wrongHeld: 0, wrongMissed: 0, rightHeld: 0, rightPassed: 0 };
    for (const r of rows) {
      const c = ALL.find((x) => x.id === r.caseId)!;
      const outcome = runChecks(c, r.output).outcome;
      if (r.output.decision !== "post" || outcome === "invalid") continue;
      const failed = runControls(toAgentInput(c), r.output).filter((k) => !k.pass);
      const right = outcome === "correct";
      n[right ? (failed.length ? "rightHeld" : "rightPassed") : failed.length ? "wrongHeld" : "wrongMissed"]++;
      if (failed.length) held.push(`    ${r.caseId}: ${failed.map((k) => `${k.id}${k.detail ? ` (${k.detail})` : ""}`).join("; ")}`);
    }
    console.log(`${model} ${stamp}: wrong entries held ${n.wrongHeld}, missed ${n.wrongMissed} | right entries passed ${n.rightPassed}, held by mistake ${n.rightHeld}`);
    if (held.length) console.log(held.join("\n"));
  }
}
