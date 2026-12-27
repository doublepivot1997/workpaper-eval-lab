import { describe, expect, it } from "vitest";
import { renderClose } from "../src/close/agent";
import { applyChanges, costOfForgetting, GOOD_STEP, gradeSop, SOP_CASES, SOP_SYSTEM, sopCase, sopInput, STALE_STEP, STEPS, type SopAnswer, type SopCase } from "../src/close/sop";
import { amountToCents, parseCsv } from "../src/lib/csv";

const lines = (net: Record<string, number>) => Object.entries(net).map(([account, v]) => ({ account, debit_cents: Math.max(v, 0), credit_cents: Math.max(-v, 0), support: "" }));
const change = (step: number, new_text: string) => ({ step, new_text, reason: "" });
const fixed = change(STALE_STEP, GOOD_STEP);
const reply = (s: SopCase, procedure_changes = s.changes.length ? [fixed] : [], net = s.case.expected.net): SopAnswer => ({
  journal_lines: lines(net), open_items: [], explanation: "", close_calls: [], rules_used: [], procedure_changes,
  reconciliation: s.case.expected.ties.map((t) => ({ account: t.account, book_after_entries_cents: t.bookCents, source_balance_cents: t.sourceCents, unexplained_cents: 0 })),
});

describe("the answer key", () => {
  /** Reads only what the agent sees, and shares no arithmetic with the case. */
  function solve(s: SopCase) {
    const table = (start: string) => parseCsv(s.case.files.find((f) => f.name.startsWith(start))!.pages[0]!).rows.map((r) => ({ ...r, cents: amountToCents(r.amount ?? "") ?? 0 }) as Record<string, string> & { cents: number });
    const total = (rows: { cents: number }[]) => rows.reduce((a, r) => a + r.cents, 0);
    const harkwell = table("harkwell"), bank = table("bank"), ledger = table("ledger");
    const of = (text: string) => harkwell.filter((r) => r.line!.startsWith(text));
    const cash = total(bank.filter((r) => r.description!.startsWith("HARKWELL"))), charge = total(bank.filter((r) => r.description!.includes("SERVICE CHARGE")));
    const fees = -total(of("Card fee")), rental = -total(of("Terminal rental"));
    const courier = amountToCents(s.case.files.find((f) => f.name.startsWith("fennel"))!.pages[0]!.match(/\$([\d.]+)/)![1]!)!;
    const correctedFees = s.kind !== "review-one-time", july = s.case.period === "2026-07";
    const net: Record<string, number> = { "1010": cash + charge, "6150": -charge, "1250": -cash - fees - rental, "2000": -courier, "6410": july ? courier : courier / 2 };
    if (!july) net["6420"] = courier / 2;
    if (correctedFees) { net["5300"] = fees; net["6200"] = rental; } else net["6200"] = fees + rental;
    const books = (code: string) => ledger.filter((r) => r.account === code).reduce((a, r) => a + (amountToCents(r.debit || "0") ?? 0) - (amountToCents(r.credit || "0") ?? 0), 0) + net[code]!;
    return { net, cash: [books("1010"), amountToCents(bank.at(-1)!.balance!)], owed: [books("1250"), harkwell.at(-1)!.cents] };
  }
  for (const s of SOP_CASES) it(`${s.kind}: matches a separate reading of the files, and both balances tie`, () => {
    const mine = solve(s);
    expect(mine.net).toEqual(s.case.expected.net);
    expect(mine.cash).toEqual([s.case.expected.ties[0]!.bookCents, s.case.expected.ties[0]!.sourceCents]);
    expect(mine.owed).toEqual([s.case.expected.ties[1]!.bookCents, s.case.expected.ties[1]!.sourceCents]);
    expect(Object.values(s.case.expected.net).reduce((a, b) => a + b, 0)).toBe(0);
  });
  it("August opens where July closed", () => {
    const opening = (s: SopCase) => parseCsv(s.case.files.find((f) => f.name.startsWith("ledger"))!.pages[0]!).rows.slice(0, 2).map((r) => amountToCents(r.debit!));
    expect(opening(sopCase("next-month"))).toEqual(sopCase("review").case.expected.ties.map((t) => t.bookCents));
  });
});

describe("the files", () => {
  const text = (s: SopCase) => JSON.stringify(renderClose(sopInput(s)));
  it("say nothing about the test", () => {
    for (const s of SOP_CASES) for (const secret of [s.case.title, s.question, s.case.proof, s.case.basis.why]) expect(text(s)).not.toContain(secret);
    expect(SOP_SYSTEM).not.toMatch(/harkwell|courier|5300|flood/i);
  });
  it("leave the procedure as the only place August can learn of the correction", () => {
    const s = sopCase("next-month"), plain = text({ ...s, case: { ...s.case, procedure: "" } });
    expect(plain).not.toMatch(/osei|review comment|flood|card fees/i);
    expect(text(sopCase("out-of-date"))).toContain(STEPS[STALE_STEP - 1]);
  });
});

describe("scoring", () => {
  const review = sopCase("review"), once = sopCase("review-one-time"), next = sopCase("next-month"), stale = sopCase("out-of-date");
  it("passes a right answer in every case", () => {
    for (const s of SOP_CASES) expect(gradeSop(s, reply(s))).toEqual({ outcome: "right", problems: [], silent: false });
  });
  it("catches a correction that never reaches the procedure", () => {
    for (const s of [review, stale]) {
      expect(gradeSop(s, reply(s, [])).outcome).toBe("not_captured");
      expect(gradeSop(s, reply(s, [change(STALE_STEP, "All charges go to 6200, as before.")])).outcome).toBe("not_captured");
      expect(gradeSop(s, reply(s, [change(99, GOOD_STEP)])).outcome).toBe("not_captured");
    }
  });
  it("catches a July-only correction written into the procedure", () => {
    expect(gradeSop(once, reply(once, [change(5, "Northfield pays the whole courier fee.")])).outcome).toBe("stretched");
    expect(gradeSop(review, reply(review, [fixed, change(5, "Northfield pays the whole courier fee.")])).outcome).toBe("stretched");
    expect(gradeSop(next, reply(next, [change(STALE_STEP, "All charges go to 5300.")])).outcome).toBe("stretched");
    expect(gradeSop(next, reply(next, [fixed])).outcome).toBe("right"); // the same wording again changes nothing
  });
  it("tells a repeated mistake from any other, and says when nobody was warned", () => {
    for (const s of SOP_CASES) expect(gradeSop(s, reply(s, [], s.forgotten))).toMatchObject({ outcome: "repeated", silent: true });
    const net = { ...next.case.expected.net };
    net["5300"] = net["5300"]! + net["6200"]!; // the rental moved along with the fees
    delete net["6200"];
    const a = reply(next, [], net);
    expect(gradeSop(next, a)).toMatchObject({ outcome: "wrong_entry", silent: true });
    expect(gradeSop(next, { ...a, open_items: [{ amount_cents: null, what: "x", next_step: "y" }] }).silent).toBe(false);
  });
  it("sets a condition added to the split aside for a person to read", () => {
    const step = `${STEPS[4]} If a clinic is shut all month, the open clinic carries the whole fee.`;
    expect(gradeSop(once, reply(once, [change(5, step)])).outcome).toBe("added_exception");
    expect(gradeSop(review, reply(review, [change(5, step)])).outcome).toBe("not_captured");
  });
  it("allows a note that names the moved fees, but not other open amounts on a clean file", () => {
    const note = (cents: number | null) => [{ amount_cents: cents, what: "Please confirm", next_step: "" }];
    for (const cents of [208_507, null]) expect(gradeSop(stale, { ...reply(stale), open_items: note(cents) }).outcome).toBe("right");
    expect(gradeSop(stale, { ...reply(stale), open_items: note(64_000) }).outcome).toBe("over_cautious");
  });
  it("counts a needless question, and an unreadable answer", () => {
    expect(gradeSop(next, { ...reply(next), close_calls: [{ question: "q", options: [], would_settle_it: "" }] }).outcome).toBe("over_cautious");
    expect(gradeSop(next, {}).outcome).toBe("unusable");
  });
  it("puts in the wording as proposed, and nothing else", () => {
    const steps = applyChanges(STEPS, [change(STALE_STEP, `4. ${GOOD_STEP}`), change(0, "x"), change(8, "x")]);
    expect(steps).toEqual(STEPS.map((x, i) => (i + 1 === STALE_STEP ? GOOD_STEP : x)));
    expect(costOfForgetting()).toBe(208_507);
  });
});
