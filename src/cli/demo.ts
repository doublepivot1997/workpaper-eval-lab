/**
 * The live demo: a page where a visitor picks a case and watches the agent answer.
 *
 *   npm run demo                      # practice mode: saved answers, calls nothing, spends nothing
 *   npm run demo -- --live            # paid: every run on the page calls the Claude API
 *   npm run demo:host                 # paid, and open to the internet: what a hosting service runs
 *
 * Paid mode needs DEMO_CODE (the access code visitors must have, 12 characters or more) in the environment or .env.local.
 * DEMO_DAILY_USD sets the most it may spend in a day (default 5). --standard turns fast mode off, which halves the price.
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { parseArgs } from "node:util";
import { DEMO_CASES, Gate, learnView, liveRunner, OWN_LIMIT, publicCase, Refused, runDemo, savedRunner, type Event } from "../demo/demo";
import { apiClient, dollarsOf, root } from "./shared";

const { values: v } = parseArgs({ options: {
  live: { type: "boolean", default: false }, standard: { type: "boolean", default: false },
  port: { type: "string", default: process.env.PORT ?? "4780" }, host: { type: "string", default: "127.0.0.1" }, model: { type: "string", default: "claude-opus-5-5" },
} });
const env = path.join(root, ".env.local");
if (fs.existsSync(env)) process.loadEnvFile(env);

const live = v.live!, speed = v.standard ? "standard" : "fast", model = v.model!;
/** Twenty fast tries on December 17, 2026 cost $4.07, about $0.20 each with the scoring calls. Set aside more than twice that for each run. */
const perRunUsd = speed === "fast" ? 0.5 : 0.25;
const code = live ? process.env.DEMO_CODE ?? "" : "practice-mode";
if (live && code.length < 12) throw new Error("Paid mode needs DEMO_CODE, 12 characters or more, in the environment or .env.local. Nothing was started.");
const gate = new Gate({ code, dailyUsd: dollarsOf(process.env.DEMO_DAILY_USD ?? "5"), perRunUsd, file: live ? path.join(root, "runs", "partial", "demo-spend.json") : undefined });
const saved = () => (JSON.parse(fs.readFileSync(path.join(root, "runs", "fix", "2026-12-16T04-38-49", "results.json"), "utf8")) as { rows: Record<string, unknown>[] }).rows;
/** The procedure-update example is always a replay of this saved run, in practice mode and in paid mode. */
const learn = learnView(JSON.parse(fs.readFileSync(path.join(root, "runs", "sop", "2026-12-28T21-29-17", "results.json"), "utf8")));
const runner = live ? liveRunner(apiClient(), model, speed) : savedRunner(saved());
const logFile = path.join(root, "runs", "partial", "demo-runs.jsonl");
const log = live ? (line: unknown) => { fs.mkdirSync(path.dirname(logFile), { recursive: true }); fs.appendFileSync(logFile, JSON.stringify(line) + "\n"); } : undefined;

const page = () => fs.readFileSync(path.join(root, "design", "demo", "index.html"), "utf8");
const HEADERS = {
  "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "x-frame-options": "DENY", "cache-control": "no-store",
  // The page's own script and styles are inline. Nothing else may run, and it may only call this server.
  "content-security-policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; connect-src 'self'; base-uri 'none'; form-action 'none'",
};

async function bodyOf(req: http.IncomingMessage): Promise<unknown> {
  let text = "";
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 4000) throw new Refused(413, "That request is too long.");
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Refused(400, "That request could not be read.");
  }
}

const server = http.createServer(async (req, res) => {
  const json = (status: number, data: unknown) => res.writeHead(status, { ...HEADERS, "content-type": "application/json; charset=utf-8" }).end(JSON.stringify(data));
  try {
    const url = new URL(req.url ?? "/", "http://x").pathname;
    if (req.method === "GET" && url === "/") return void res.writeHead(200, { ...HEADERS, "content-type": "text/html; charset=utf-8" }).end(page());
    if (req.method === "GET" && url === "/api/cases") return void json(200, { live, model, speed, ownLimit: OWN_LIMIT, cases: DEMO_CASES.map(publicCase), learn });
    // A host passes the visitor's address in this header, and the last entry is the one the host itself added.
    const who = String(req.headers["x-forwarded-for"] ?? "").split(",").at(-1)!.trim() || req.socket.remoteAddress || "anyone";
    if (req.method === "GET" && url === "/api/status") { gate.check(req.headers["x-demo-code"], who); return void json(200, gate.status()); }
    if (req.method === "POST" && url === "/api/run") {
      // Practice mode spends nothing, so it asks for no code.
      const go = await runDemo(gate, live ? req.headers["x-demo-code"] : code, await bodyOf(req), runner, { model, speed, live, who, log });
      // One line of JSON for each step, so the page can show progress while the agent works.
      res.writeHead(200, { ...HEADERS, "content-type": "application/x-ndjson; charset=utf-8", "x-accel-buffering": "no" });
      const send = (e: Event) => void res.write(JSON.stringify(e) + "\n");
      await go(send);
      return void res.end();
    }
    json(404, { error: "Not found." });
  } catch (e) {
    if (e instanceof Refused) return void json(e.status, { error: e.message });
    console.error(e);
    if (!res.headersSent) json(500, { error: "Something went wrong on our side." });
    else res.end();
  }
});

server.listen(Number(v.port), v.host, () => {
  const s = gate.status();
  console.log(live
    ? `\nLive demo at http://${v.host}:${v.port}  PAID: each run calls ${model}${speed === "fast" ? " in fast mode" : ""}. Up to $${s.dailyUsd.toFixed(2)} a day, $${perRunUsd.toFixed(2)} set aside for each run, $${s.leftUsd.toFixed(2)} left today.\nVisitors need the access code. Stop with Control + C.\n`
    : `\nPractice demo at http://${v.host}:${v.port}  It replays saved answers. Nothing is called or spent. Add --live for paid runs.\nStop with Control + C.\n`);
});
