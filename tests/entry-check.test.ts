import fs from "node:fs";
import path from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { runCloseAgent } from "../src/close/agent";
import { CLOSE_CASES } from "../src/close/catalog";
import { answerErrors } from "../src/close/entry-check";
import { CloseAnswer, toCloseInput } from "../src/close/types";
import { CarefulAnswer } from "../src/open/careful";
import { OPEN_CASES } from "../src/open/cases";
import { NEW_CASES, SETTLED_CASES } from "../src/open/fix-cases";

const line = (account: string, cents: number) => ({ account, debit_cents: Math.max(cents, 0), credit_cents: Math.max(-cents, 0), support: "s" });
const c = CLOSE_CASES[0]!, input = toCloseInput(c);
const [A, B] = c.chartOfAccounts.map((a) => a.code) as [string, string];
const answer = (lines: ReturnType<typeof line>[]) => ({ journal_lines: lines, reconciliation: [], open_items: [], explanation: "" });
const good = answer([line(A, 93_600), line(B, -93_600)]), bad = answer([line(A, 9_360), line(B, -93_600)]);

function fake(replies: unknown[]) {
  const seen: Anthropic.MessageParam[][] = [];
  const client = { messages: { stream(p: { messages: Anthropic.MessageParam[] }) {
    seen.push(structuredClone(p.messages));
    const text = JSON.stringify(replies[seen.length - 1]);
    return { on() {}, finalMessage: async () => ({ stop_reason: "end_turn", content: [{ type: "text", text }], usage: { input_tokens: 1, output_tokens: 1 } }) };
  } } } as unknown as Anthropic;
  return { client, seen };
}
const go = (client: Anthropic, check?: boolean) => runCloseAgent(client, input, "claude-opus-5-5", "high", { check });

describe("the entry check", () => {
  it("lets a good entry through without asking again", async () => {
    const f = fake([good]), r = await go(f.client);
    expect(f.seen).toHaveLength(1);
    expect(r).toMatchObject({ output: good });
    expect(r.sentBack).toBeUndefined();
  });
  it("sends a bad entry back once, says why, and counts the cost of both answers", async () => {
    const f = fake([bad, good]), r = await go(f.client);
    expect(f.seen[1]!.at(-1)!.content).toContain("Debits are 9360 cents and credits are 93600 cents.");
    expect(r.output).toEqual(good);
    expect(r.sentBack).toHaveLength(1);
    expect(r.heldFor).toBeUndefined();
    expect(r.usage.output_tokens).toBe(2);
  });
  it("holds an entry that is still wrong the second time, and stops there", async () => {
    const f = fake([bad, bad, good]), r = await go(f.client);
    expect(f.seen).toHaveLength(2);
    expect(r.output).toEqual(bad);
    expect(r.heldFor).toHaveLength(1);
  });
  it("can be turned off, to compare with the agent as first tested", async () => {
    const f = fake([bad]), r = await go(f.client, false);
    expect(f.seen).toHaveLength(1);
    expect(r).not.toHaveProperty("heldFor");
  });
  it("looks inside every treatment of a close call", () => {
    const a = { ...good, close_calls: [{ question: "q", options: [{ treatment: "loan", journal_lines: good.journal_lines }, { treatment: "equity", journal_lines: [line("9999", 5), line(B, -5)] }] }] };
    expect(answerErrors(c.chartOfAccounts, a)).toEqual(['Under "equity": Account 9999 does not exist.']);
  });
  it("refuses only the two broken entries among the answers saved before it was built", () => {
    const root = path.join(import.meta.dirname, "..", "runs"), refused: string[] = [];
    let checked = 0;
    const cases = [...CLOSE_CASES, ...OPEN_CASES, ...NEW_CASES, ...SETTLED_CASES.map((s) => s.case)];
    // Named one by one, so that later runs, where the check was on, don't change what this shows.
    for (const run of ["close/2026-12-15T19-02-35", "open/2026-12-16T04-07-31", "open/2026-12-16T04-19-32", "fix/2026-12-16T04-32-02", "fix/2026-12-16T04-38-49", "find/2026-12-16T23-45-48", "find/2026-12-17T18-33-37"]) {
      for (const r of JSON.parse(fs.readFileSync(path.join(root, run, "results.json"), "utf8")).rows) {
        const a = CarefulAnswer.safeParse(r.output), b = CloseAnswer.safeParse(r.output);
        if (!b.success) continue;
        checked++;
        const errors = answerErrors(cases.find((x) => x.id === (r.caseId ?? r.id))!.chartOfAccounts, a.success ? a.data : b.data);
        if (errors.length) refused.push(`${run} ${r.caseId ?? r.id}: ${errors.join(" ")}`);
      }
    }
    expect(checked).toBe(224);
    expect(refused).toEqual([expect.stringContaining("close-brokerage-02: Debits are"), expect.stringContaining("open-cutoff: Debits are")]);
  });
});
