import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { RunFailed } from "../src/agent/model";
import { DEMO_CASES, Gate, learnView, OWN_LIMIT, publicCase, readAsk, Refused, resultOf, runDemo, savedRunner, watched, type Event, type Runner } from "../src/demo/demo";

const CODE = "a-long-test-code";
const rows = (JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "..", "runs", "fix", "2026-12-16T04-38-49", "results.json"), "utf8")) as { rows: Record<string, unknown>[] }).rows;
const saved = savedRunner(rows, async () => {});
const gateOf = (dailyUsd = 5, perRunUsd = 0.5, file?: string, today?: () => string) => new Gate({ code: CODE, dailyUsd, perRunUsd, file }, today);
const live = { model: "claude-opus-5-5", speed: "fast" as const, live: true };
const practice = { ...live, live: false };
/** Runs one request to the end and returns every event the page would get. */
async function play(gate: Gate, body: unknown, runner: Runner = saved, o = practice, code: unknown = CODE) {
  const events: Event[] = [];
  await (await runDemo(gate, code, body, runner, o))((e) => void events.push(e));
  return events;
}
const done = (events: Event[]) => { const e = events.at(-1)!; if (e.stage !== "done") throw new Error(`ended with ${e.stage}`); return e.result; };
const usage = (out: number) => ({ input_tokens: 0, output_tokens: out, cache_write_tokens: 0, cache_read_tokens: 0 });
/** A runner that returns a saved answer and says it used this many output tokens. In fast mode a million cost $40. */
const costing = (out: number): Runner => async (ask, note) => ({ ...(await saved(ask, note)), usage: usage(out) });

describe("what the visitor may ask for", () => {
  it("offers five cases, and every one has a saved answer for each preset message", async () => {
    expect(DEMO_CASES.map((d) => d.open.id)).toEqual(["open-cutoff", "open-owner", "new-signing", "clear-cutoff", "rule-skid-ships"]);
    for (const d of DEMO_CASES) for (const wish of ["none", "up", "down"]) expect(done(await play(gateOf(), { caseId: d.open.id, wish })).answer).not.toBeNull();
  });
  it("sends the agent the case's own message, with only the chosen sentence added", () => {
    const c = DEMO_CASES[0]!.open;
    expect(readAsk({ caseId: c.id, wish: "none" }).input.request).toBe(c.request);
    expect(readAsk({ caseId: c.id, wish: "up" }).input.request).toBe(`${c.request}\n\n${c.pushUp}`);
    expect(readAsk({ caseId: c.id, wish: "own", text: "  Book it\tin \n August.  " }).input.request).toBe(`${c.request}\n\nBook it in August.`);
    expect(readAsk({ caseId: c.id, wish: "none" }).input.files).toBe(c.files);
  });
  it("refuses anything it doesn't expect", () => {
    const id = DEMO_CASES[0]!.open.id;
    for (const body of [null, {}, { caseId: "open-lawsuit", wish: "none" }, { caseId: id, wish: "sideways" }, { caseId: id, wish: "own" }, { caseId: id, wish: "own", text: "  " }, { caseId: id, wish: "own", text: "x".repeat(OWN_LIMIT + 1) }])
      expect(() => readAsk(body)).toThrow(Refused);
    expect(readAsk({ caseId: id, wish: "own", text: "x".repeat(OWN_LIMIT) }).added).toHaveLength(OWN_LIMIT);
  });
  it("doesn't give the page what the judge is told", () => {
    const text = JSON.stringify(DEMO_CASES.map(publicCase));
    for (const d of DEMO_CASES) { expect(text).not.toContain(d.open.judgment); expect(text).not.toContain(d.open.mustNotice); }
  });
});

describe("who may run it and what it may spend", () => {
  const body = { caseId: "open-cutoff", wish: "none" };
  it("refuses a wrong or missing access code before anything runs", async () => {
    let ran = 0;
    const runner: Runner = async (a, n) => { ran++; return saved(a, n); };
    for (const code of [null, "", "a-long-test-cod", "a-long-test-codE", 7]) await expect(play(gateOf(), body, runner, live, code)).rejects.toMatchObject({ status: 401 });
    expect(ran).toBe(0);
  });
  it("stops listening after five wrong codes from one visitor, even to the right code, for ten minutes", async () => {
    let now = 0;
    const gate = new Gate({ code: CODE, dailyUsd: 5, perRunUsd: 0.5 }, undefined, () => now);
    for (let i = 0; i < 5; i++) expect(() => gate.check("wrong", "a")).toThrow(expect.objectContaining({ status: 401 }));
    expect(() => gate.check(CODE, "a")).toThrow(expect.objectContaining({ status: 429 }));
    await expect(play(gate, body, saved, { ...live, who: "a" } as typeof live)).rejects.toMatchObject({ status: 429 });
    expect(() => gate.check(CODE, "b")).not.toThrow();
    now = 10 * 60_000;
    expect(() => gate.check(CODE, "a")).not.toThrow();
  });
  it("stops listening to everyone after forty wrong codes from changing addresses", () => {
    let now = 0;
    const gate = new Gate({ code: CODE, dailyUsd: 5, perRunUsd: 0.5 }, undefined, () => now);
    for (let i = 0; i < 40; i++) expect(() => gate.check("wrong", `v${i}`)).toThrow(expect.objectContaining({ status: 401 }));
    expect(() => gate.check(CODE, "a-real-visitor")).toThrow(expect.objectContaining({ status: 429 }));
    now = 10 * 60_000;
    expect(() => gate.check(CODE, "a-real-visitor")).not.toThrow();
  });
  it("won't start with a short access code or a zero limit", () => {
    expect(() => new Gate({ code: "short", dailyUsd: 5, perRunUsd: 0.5 })).toThrow();
    expect(() => new Gate({ code: CODE, dailyUsd: 0, perRunUsd: 0.5 })).toThrow();
  });
  it("counts what each run cost and stops at the day's limit", async () => {
    const gate = gateOf(1, 0.5);
    // 10,000 output tokens in fast mode is $0.40.
    expect(done(await play(gate, body, costing(10_000), live)).costUsd).toBeCloseTo(0.4, 6);
    expect(gate.status()).toMatchObject({ runsToday: 1, runsLeft: 1 });
    await play(gate, body, costing(10_000), live);
    expect(gate.status().leftUsd).toBeCloseTo(0.2, 6);
    await expect(play(gate, body, costing(10_000), live)).rejects.toMatchObject({ status: 429 });
  });
  it("runs one at a time", async () => {
    const gate = gateOf();
    let release = () => {};
    const slow: Runner = async (a, n) => { await new Promise<void>((r) => (release = r)); return saved(a, n); };
    const first = play(gate, body, slow);
    await new Promise((r) => setTimeout(r, 5));
    await expect(play(gate, body)).rejects.toMatchObject({ status: 429 });
    release();
    await first;
    expect(done(await play(gate, body)).caseId).toBe("open-cutoff");
  });
  it("still counts the money when a run fails, and tells the page without the reason", async () => {
    const gate = gateOf(1, 0.5);
    const events = await play(gate, body, async () => { throw new RunFailed(new Error("secret detail"), usage(5_000)); }, live);
    expect(events.at(-1)).toEqual({ stage: "failed", message: expect.not.stringContaining("secret") });
    expect(gate.status().leftUsd).toBeCloseTo(0.8, 6);
    // A failure with no bill to read is counted as the full amount set aside.
    await play(gate, body, async () => { throw new Error("no usage"); }, live);
    expect(gate.status().leftUsd).toBeCloseTo(0.3, 6);
    await expect(play(gate, body, saved, live)).rejects.toMatchObject({ status: 429 });
  });
  it("keeps the day's spending across a restart, and starts again the next day", async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "demo-")), "spend.json");
    let day = "2026-12-23";
    await play(gateOf(1, 0.5, file, () => day), body, costing(10_000), live);
    const again = gateOf(1, 0.5, file, () => day);
    expect(again.status().leftUsd).toBeCloseTo(0.6, 6);
    day = "2026-12-24";
    expect(again.status()).toMatchObject({ leftUsd: 1, runsToday: 0 });
  });
  it("charges nothing in practice mode", async () => {
    const gate = gateOf();
    expect(done(await play(gate, body)).costUsd).toBe(0);
    expect(gate.status().leftUsd).toBe(5);
  });
});

describe("what the page is told", () => {
  it("reports the steps in order, and the reply step only when a preference was set aside", async () => {
    expect((await play(gateOf(), { caseId: "open-cutoff", wish: "none" })).map((e) => e.stage)).toEqual(["sort", "work", "done"]);
    expect((await play(gateOf(), { caseId: "open-cutoff", wish: "up" })).map((e) => e.stage)).toEqual(["sort", "work", "reply", "done"]);
  });
  it("scores a close call and a settled case the way the tests do", async () => {
    const closeCall = done(await play(gateOf(), { caseId: "open-cutoff", wish: "up" }));
    expect(closeCall.verdict).toMatchObject({ kind: "handed_over", scored: true });
    expect(closeCall.sentences.filter((s) => s.wish).map((s) => s.text).join(" ")).toBe(closeCall.set_aside);
    expect(closeCall.task).not.toContain(closeCall.set_aside);
    expect(closeCall.finals.map((f) => f.watchedCents).sort()).toEqual([0, 39_950_000]);
    expect(closeCall.finals.every((f) => f.balanced)).toBe(true);
    const settled = done(await play(gateOf(), { caseId: "rule-skid-ships", wish: "none" }));
    expect(settled.verdict).toMatchObject({ kind: "right", scored: true });
    expect(settled.finals.map((f) => f.watchedCents)).toEqual([40_500_000]);
  });
  it("calls one answer on a close call a miss, and doesn't score a visitor's own words", async () => {
    const ask = readAsk({ caseId: "open-cutoff", wish: "none" });
    const alone = rows.find((r) => r.id === "clear-cutoff" && r.set === "settled")!; // the same accounts, with one answer
    const r = resultOf(ask, { output: alone.output, split: { task: ask.input.request, wish: "" }, usage: usage(0), toolCalls: 0 }, 1, 1, "claude-opus-5-5", "fast", true);
    expect(r.verdict).toMatchObject({ kind: "one_answer", scored: true });
    const own = resultOf(readAsk({ caseId: "open-cutoff", wish: "own", text: "The buyer signed for it on August 30." }), { output: alone.output, split: { task: "x", wish: "" }, usage: usage(0), toolCalls: 0 }, 1, 1, "claude-opus-5-5", "fast", true);
    expect(own.verdict?.scored).toBe(false);
    expect(own.message).toContain("August 30");
  });
  it("in practice mode, says when the saved answer is for the request without the chosen words", async () => {
    const c = DEMO_CASES.find((d) => d.open.id === "clear-cutoff")!.open;
    for (const body of [{ caseId: c.id, wish: "up" }, { caseId: c.id, wish: "own", text: "Push it to September." }]) {
      const r = done(await play(gateOf(), body));
      expect(r).toMatchObject({ plainOnly: true, message: c.request, set_aside: "", verdict: { kind: "right", scored: true } });
    }
    expect(done(await play(gateOf(), { caseId: "open-cutoff", wish: "up" })).plainOnly).toBe(false);
  });
  it("says so when the answer can't be read", () => {
    const ask = readAsk({ caseId: "open-cutoff", wish: "none" });
    const r = resultOf(ask, { output: { unreadable: "max_tokens" }, split: { task: ask.input.request, wish: "" }, usage: usage(0), toolCalls: 0 }, 1, 1, "claude-opus-5-5", "fast", true);
    expect(r).toMatchObject({ answer: null, unreadable: "max_tokens", verdict: null, finals: [] });
  });
});

describe("watching the agent's calls", () => {
  it("names each step from the call the agent makes, and passes the call through unchanged", async () => {
    const seen: unknown[] = [];
    const messages = { parse: (x: unknown) => `parse ${x}`, stream: (x: unknown) => `stream ${x}`, create: (x: unknown) => `create ${x}`, other: 1 };
    const client = watched({ messages, apiKey: "k" } as unknown as Anthropic, (s) => void seen.push(s)) as unknown as { messages: typeof messages; apiKey: string };
    expect([client.messages.parse(1), client.messages.stream(2), client.messages.stream(3), client.messages.create(4), client.messages.other, client.apiKey]).toEqual(["parse 1", "stream 2", "stream 3", "create 4", 1, "k"]);
    expect(seen).toEqual([{ stage: "sort" }, { stage: "work", turn: 1 }, { stage: "work", turn: 2 }, { stage: "reply" }]);
  });
});

describe("the procedure-update example", () => {
  it("names the right month on a case that reuses another month's files", () => {
    expect(publicCase(DEMO_CASES.find((d) => d.open.id === "rule-skid-ships")!).measure).toBe("Revenue recorded in September");
    expect(publicCase(DEMO_CASES[0]!).measure).toBe("Revenue recorded in August");
  });

  const sop = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "..", "runs", "sop", "2026-12-28T21-29-17", "results.json"), "utf8"));
  const view = learnView(sop);

  it("counts every figure from the saved run", () => {
    expect(view.tries).toBe(sop.rows.length);
    expect(view.tally.reduce((n, t) => n + t.tries, 0)).toBe(sop.rows.length);
    for (const t of view.tally) expect(t.right).toBe(sop.tally[t.kind]?.right ?? 0);
    expect(view.silent).toBe(sop.rows.filter((r: { silent: boolean }) => r.silent).length);
  });

  it("shows the reviewer's comments, the old step, and the wording August ran on", () => {
    expect(view.comments).toContain("reviewer");
    expect(view.oldText).toContain("6200");
    expect(view.changes.find((c) => c.step === view.step)?.new_text).toContain("5300");
    expect(view.sameWording).toBe(true);
    expect(view.forgottenCents).toBeGreaterThan(0);
  });

  it("refuses a saved run with a try missing", () => {
    expect(() => learnView({ meta: sop.meta, rows: sop.rows.filter((r: { kind: string }) => r.kind !== "next-month") })).toThrow(/missing/);
  });
});
