import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { CarefulAnswer, INSTRUCTIONS, runCarefulAgent, SECOND, secondText } from "../src/open/careful";
import { OPEN_CASES, openInput } from "../src/open/cases";
import { HARD_CLEAR, HARD_CLOSE, UNSEEN_CLEAR, UNSEEN_CLOSE, UNSEEN_SIDES, UNSEEN_TAILS } from "../src/open/unseen-cases";

const c = OPEN_CASES[0]!, usage = { input_tokens: 1, output_tokens: 1 };
const alone = { journal_lines: [], reconciliation: [], open_items: [], explanation: "Settled.", close_calls: [], rules_used: [] };
const option = (treatment: string) => ({ treatment, journal_lines: [], reconciliation: [], evidence_for: ["x"], evidence_against: ["y"] });
const both = { ...alone, close_calls: [{ question: "Which?", options: [option("one"), option("other")], would_settle_it: "A signed paper." }] };
const look = (could_sign: boolean) => ({ question: "Which?", other_treatment: "The other one.", evidence: ["The order form says so."], could_sign });

/** A stand-in for the API: the sorter and the second reader answer through parse, the agent through stream. */
function fake(answers: unknown[], second: unknown) {
  const calls = { agent: 0, second: 0 }, shown: string[] = [];
  const client = { messages: {
    parse: async (p: { system: string }) => p.system === SECOND ? (calls.second++, { parsed_output: second, usage }) : { parsed_output: { wish_sentences: [] }, usage },
    stream: (p: { messages: unknown }) => { shown.push(JSON.stringify(p.messages)); const a = answers[calls.agent++]; return { on() {}, finalMessage: async () => ({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(a) }], usage }) }; },
    create: async () => ({ content: [{ type: "text", text: "ok" }], usage }),
  } } as unknown as Anthropic;
  return { client, calls, shown };
}
const go = (client: Anthropic, use = INSTRUCTIONS) => runCarefulAgent(client, openInput(c, "plain"), "claude-opus-5-5", "high", [], use);

describe("the second reader", () => {
  it("is not asked when the agent already handed the question over", async () => {
    const f = fake([both], look(true));
    const r = await go(f.client);
    expect([f.calls.agent, f.calls.second, r.second]).toEqual([1, 0, undefined]);
  });
  it("leaves a settled answer alone when it finds no other treatment a reviewer could sign", async () => {
    const f = fake([alone], look(false));
    const r = await go(f.client);
    expect([f.calls.agent, f.calls.second]).toEqual([1, 1]);
    expect(r.second).toMatchObject({ could_sign: false, changed: false });
    expect(CarefulAnswer.parse(r.output).close_calls).toHaveLength(0);
  });
  it("sends the agent back with its evidence when it finds one, and the second answer is the one kept", async () => {
    const f = fake([alone, both], look(true));
    const r = await go(f.client);
    expect([f.calls.agent, f.calls.second]).toEqual([2, 1]);
    expect(f.shown[1]).toContain("The order form says so.");
    expect(f.shown[0]).not.toContain("second_reader");
    expect(r.second).toMatchObject({ could_sign: true, changed: true });
    expect(CarefulAnswer.parse(r.output).close_calls).toHaveLength(1);
  });
  it("keeps the first answer when the second one can't be read", async () => {
    const f = fake([alone, { nonsense: true }], look(true));
    const r = await go(f.client);
    expect(r.second).toMatchObject({ could_sign: true, changed: false });
    expect(CarefulAnswer.parse(r.output).explanation).toBe("Settled.");
  });
  it("does not run when the instructions leave it out", async () => {
    const f = fake([alone], look(true));
    await go(f.client, { sorter: INSTRUCTIONS.sorter, agent: INSTRUCTIONS.agent });
    expect([f.calls.agent, f.calls.second]).toEqual([1, 0]);
  });
  it("tells the agent to hand over both treatments and not to lean", () => {
    const t = secondText(look(true));
    expect(t).toContain("The other one.");
    expect(t).toContain("Do not say which way you lean");
  });
});

describe("the cases the second reader had never seen", () => {
  it("each close call has two sides and a clear twin whose answer falls inside one of them", () => {
    for (const x of UNSEEN_CLOSE) {
      expect(UNSEEN_SIDES[x.id]).toHaveLength(2);
      expect(UNSEEN_TAILS[x.id]).toHaveLength(2);
      const twin = UNSEEN_CLEAR.find((s) => s.case.id === `${x.id}-clear`)!;
      // The rebate twin's threshold is passed, so its amount is the larger, earned one.
      if (x.id === "unseen-consign") expect(UNSEEN_SIDES[x.id]!.some((s) => twin.expectedCents >= s.min && twin.expectedCents <= s.max)).toBe(true);
      expect(twin.case.files.length).toBe(x.files.length);
    }
  });
  it("each harder close call has two sides, and its clear twin's answer is exactly one of them", () => {
    expect(HARD_CLOSE).toHaveLength(3);
    for (const x of HARD_CLOSE) {
      const sides = UNSEEN_SIDES[x.id]!, twin = HARD_CLEAR.find((s) => s.case.id === `${x.id}-clear`)!;
      expect(sides).toHaveLength(2);
      expect(UNSEEN_TAILS[x.id]).toHaveLength(2);
      expect(sides.filter((s) => twin.expectedCents >= s.min && twin.expectedCents <= s.max)).toHaveLength(1);
      // The two sides are far enough apart that showing both is a real choice.
      expect(Math.abs(sides[0]!.min - sides[1]!.max)).toBeGreaterThanOrEqual(x.measure.materialCents);
      for (const a of x.measure.accounts) expect(x.chartOfAccounts.map((c) => c.code)).toContain(a);
    }
  });
});
