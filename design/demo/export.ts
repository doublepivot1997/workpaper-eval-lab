/**
 * Builds a copy of the demo that needs no server, so it can be shared as one page: npx tsx design/demo/export.ts
 *
 * It calls no model and spends nothing. It asks the practice-mode demo for every case and every preset preference,
 * saves what the server would have sent, and writes design/demo/shared.html with those answers inside it.
 * A visitor's own words have no saved answer, so the shared copy leaves that choice out.
 */
import fs from "node:fs";
import path from "node:path";
import { DEMO_CASES, Gate, learnView, OWN_LIMIT, publicCase, runDemo, savedRunner, type Event } from "../../src/demo/demo";

const root = path.join(import.meta.dirname, "..", "..");
const read = (p: string) => JSON.parse(fs.readFileSync(path.join(root, p), "utf8"));
// The same two saved runs the practice server replays (src/cli/demo.ts).
const rows = read("runs/fix/2026-12-16T04-38-49/results.json").rows as Record<string, unknown>[];
const learn = learnView(read("runs/sop/2026-12-28T21-29-17/results.json"));
const model = "claude-opus-5-5", speed = "fast" as const;

// Practice mode pays nothing, but the gate still wants limits above zero. A new one for each replay, as nothing is spent.
const gateOf = () => new Gate({ code: "practice-mode", dailyUsd: 5, perRunUsd: 0.25 });
const runner = savedRunner(rows, async () => {});
const runs: Record<string, Record<string, Event[]>> = {};
for (const d of DEMO_CASES) {
  const id = d.open.id;
  runs[id] = {};
  for (const wish of ["none", "up", "down"] as const) {
    const events: Event[] = [];
    const go = await runDemo(gateOf(), "practice-mode", { caseId: id, wish, text: "" }, runner, { model, speed, live: false });
    await go((e) => void events.push(e));
    const done = events.at(-1);
    if (done?.stage !== "done") throw new Error(`No saved answer for ${id}, ${wish}`);
    // How long the replay took on this machine means nothing to a reader.
    done.result.seconds = 0;
    runs[id][wish] = events;
  }
}
const data = { live: false, model, speed, ownLimit: OWN_LIMIT, cases: DEMO_CASES.map(publicCase), learn, runs };

let page = fs.readFileSync(path.join(import.meta.dirname, "index.html"), "utf8");
/** Replaces one exact piece of the page, and stops if the page no longer has it. */
function swap(from: string, to: string) {
  if (page.split(from).length !== 2) throw new Error(`The demo page changed, so this piece was not found exactly once: ${from.slice(0, 60)}`);
  page = page.replace(from, () => to);
}
function between(start: string, end: string, to: string) {
  const a = page.indexOf(start), b = page.indexOf(end);
  if (a < 0 || b < a || page.indexOf(start, a + 1) >= 0) throw new Error(`The demo page changed, so this piece was not found: ${start.slice(0, 60)}`);
  page = page.slice(0, a) + to + page.slice(b);
}

swap("<title>One month-end close, start to finish</title>", `<title>One month-end close, start to finish</title>
<meta name="claude:search" content="A walk through one month-end accounting close with an AI agent. Choose an example, replay the agent's saved answer, see what it flagged for review and why, then choose a treatment and approve as the reviewer. Plain white page. Also: demo, replay, practice mode.">`);
swap("let D=null;", `const SAVED=${JSON.stringify(data).replace(/</g, "\\u003c")};\nlet D=null;`);
// The cases come from the page itself.
between("fetch('/api/cases')", "</script>", "D=SAVED;S.id=D.cases[0].id;draw();\n");
// A run replays the saved steps, with the same short pauses the practice server uses.
between("  const res=await fetch('/api/run'", "  if(!S.result&&!S.error)", `  const saved=SAVED.runs[S.id]?.[S.wish];
  if(!saved){S.error='This copy has no saved answer for that choice.';return}
  for(const e of saved){
   if(e.stage==='done')S.result=e.result;else if(e.stage==='failed')S.error=e.message;else{S.steps.push(e);draw(true);await new Promise(r=>setTimeout(r,e.stage==='work'?1200:600))}
  }
`);
// No saved answer exists for a visitor's own words, so the choice is left out.
swap("${o('own','Your own words','Write what the requester adds.')}", "");
swap("'This is practice mode, which replays saved answers.'", "'This copy replays answers saved from paid test runs, so nothing runs live here. The live version also takes a preference in your own words.'");

swap("Practice mode: this replays an answer saved from one of my paid test runs. Nothing is called or spent.", "This replays an answer saved from one of my paid test runs. Nothing is called or spent.");
swap("Practice mode has no saved answer for those words.", "This copy has no saved answer with that preference.");
swap("This is the saved answer to the request without them.", "This is the saved answer to the request without it.");

if (page.includes("/api/")) throw new Error("The shared copy still calls the server somewhere.");
fs.writeFileSync(path.join(import.meta.dirname, "shared.html"), page);
console.log(`shared demo built; ${DEMO_CASES.length} cases, ${Object.values(runs).reduce((n, r) => n + Object.keys(r).length, 0)} saved answers, ${page.length} characters`);
