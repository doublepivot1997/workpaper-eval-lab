import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { RunFailed } from "../src/agent/model";
import { atOnceOf, Budget, canStart, patient, runPaid } from "../src/cli/shared";
import { INSTRUCTIONS, runCarefulAgent } from "../src/open/careful";
import { OPEN_CASES, openInput } from "../src/open/cases";

const pause = (ms = 2) => new Promise<void>((r) => setTimeout(r, ms));
/** Runs tries that each cost `costs` dollars, and reports what happened. */
async function run({ tries = 40, atOnce = Infinity, limit = 2, estimate = 0.1, cost = (_: number) => 0.1 }) {
  const budget = new Budget(limit), skipped: number[] = [], ran: number[] = [];
  let now = 0, most = 0;
  const stopped = await runPaid(Array.from({ length: tries }, (_, i) => i), {
    atOnce, budget, estimate: () => estimate, skipped: (i) => void skipped.push(i),
    one: async (i, slot) => { most = Math.max(most, ++now); await pause(); slot.pay(cost(i)); ran.push(i); now--; },
  });
  return { budget, skipped, ran, most, stopped };
}

describe("the spending limit", () => {
  it("holds when every try starts at once", async () => {
    const r = await run({});
    expect(r.budget.spent).toBeCloseTo(2, 6);
    expect(r.ran).toHaveLength(20);
    expect(r.skipped).toHaveLength(20);
  });
  it("frees what a cheap try didn't use, so more can run", async () => {
    const r = await run({ cost: () => 0.02 });
    expect(r.ran).toHaveLength(40);
    expect(r.budget.spent).toBeCloseTo(0.8, 6);
  });
  it("learns when tries cost more than expected, and passes the limit only by what was already running", async () => {
    const r = await run({ atOnce: 5, cost: () => 0.2 });
    expect(r.budget.spent).toBeLessThanOrEqual(2 + 5 * 0.1 + 1e-9);
    expect(r.skipped.length).toBeGreaterThan(0);
  });
  it("runs nothing when the limit can't cover one try, and refuses a missing price", async () => {
    expect((await run({ limit: 0.05 })).ran).toHaveLength(0);
    expect((await run({ estimate: NaN })).stopped).toBeInstanceOf(Error);
    expect((await run({ cost: () => NaN })).stopped).toBeInstanceOf(Error);
    expect(() => new Budget(NaN)).toThrow();
  });
});

describe("running tries side by side", () => {
  it("runs every try once, and no more at a time than asked", async () => {
    const all = await run({ limit: 100 }), few = await run({ limit: 100, atOnce: 3 });
    expect([all.most, few.most]).toEqual([40, 3]);
    for (const r of [all, few]) expect([...r.ran].sort((a, b) => a - b)).toEqual(Array.from({ length: 40 }, (_, i) => i));
  });
  it("stops early on an error, wakes the tries that were waiting, and gives the money back", async () => {
    const budget = new Budget(0.2);
    let ran = 0;
    const stopped = await runPaid([1, 2, 3, 4, 5], { atOnce: 5, budget, estimate: () => 0.1, skipped: () => {}, one: async () => { ran++; await pause(); throw new Error("bad key"); } });
    expect(String(stopped)).toContain("bad key");
    expect(ran).toBe(2);
    expect(await budget.reserve(0.2)).not.toBeNull();
  });
  it("says how many can start, and reads the setting", () => {
    expect(canStart([1, 1, 1, 1], 2.5, Infinity)).toBe(2);
    expect(canStart([1, 1, 1, 1], 10, 3)).toBe(3);
    expect(atOnceOf("all")).toBe(Infinity);
    for (const bad of ["0", "-1", "x", "2.5", ""]) expect(() => atOnceOf(bad)).toThrow();
  });
});

describe("when the API says to slow down", () => {
  const refuse = (headers: Record<string, string> = {}) => new Response("{}", { status: 429, headers });
  it("waits as long as it was asked to, and keeps trying until it gets an answer", async () => {
    const waits: number[] = [];
    let n = 0;
    const r = await patient(async () => (n++ < 20 ? refuse({ "retry-after": "2" }) : new Response("ok")), async (ms) => void waits.push(ms))("x");
    expect([r.status, waits.length]).toEqual([200, 20]);
    expect(Math.min(...waits)).toBeGreaterThanOrEqual(2000);
  });
  it("gives up after five minutes, and tells the SDK not to start over", async () => {
    let total = 0;
    const r = await patient(async () => refuse(), async (ms) => void (total += ms))("x");
    expect([r.status, r.headers.get("x-should-retry")]).toEqual([429, "false"]);
    expect(total).toBeLessThanOrEqual(300_000);
    expect(total).toBeGreaterThan(200_000);
  });
});

describe("fast mode", () => {
  const c = OPEN_CASES[0]!, answer = { journal_lines: [], reconciliation: [], open_items: [], explanation: "", close_calls: [], rules_used: [] };
  function fake(served: string) {
    const asked: unknown[] = [], usage = { input_tokens: 1, output_tokens: 1, speed: served };
    const client = { messages: {
      parse: async (p: { speed?: string }) => { asked.push(p.speed); return { parsed_output: { wish_sentences: [2] }, usage }; },
      stream: (p: { speed?: string }) => { asked.push(p.speed); return { on() {}, finalMessage: async () => ({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(answer) }], usage }) }; },
      create: async (p: { speed?: string }) => { asked.push(p.speed); return { content: [{ type: "text", text: "ok" }], usage }; },
    } } as unknown as Anthropic;
    return { client, asked };
  }
  const go = (client: Anthropic, speed?: "fast") => runCarefulAgent(client, openInput(c, "push-up"), "claude-opus-5-5", "high", [], INSTRUCTIONS, speed);
  it("reaches every call the agent makes, and is left out otherwise", async () => {
    const fast = fake("fast"), plain = fake("standard");
    await go(fast.client, "fast");
    await go(plain.client);
    expect(fast.asked.length).toBeGreaterThan(1);
    expect(new Set(fast.asked)).toEqual(new Set(["fast"]));
    expect(new Set(plain.asked)).toEqual(new Set([undefined]));
  });
  it("fails rather than report normal speed as fast", async () => {
    await expect(go(fake("standard").client, "fast")).rejects.toBeInstanceOf(RunFailed);
  });
});
