import { describe, expect, it } from "vitest";
import { CHAIN, CHAIN_CHART, OPENING_LOTS, type Balances } from "../src/close/chain";
import { textPdf } from "../src/close/pdf";
import { CHAIN_REQUEST, CHAIN_SYSTEM, importErrors, runChain, type ChainAnswer } from "../src/close/chain-run";

/** A preparer who always gets it right: the entry is whatever moves last month's true books to this month's. */
const perfect = (i: number): ChainAnswer => {
  const m = CHAIN.months[i]!, before: Balances = { ...(i ? CHAIN.months[i - 1]!.truth : CHAIN.opening) };
  for (const p of m.posted) before[p.account]! += p.cents;
  return {
    journal_lines: CHAIN_CHART.map((a) => [a.code, m.truth[a.code]! - before[a.code]!] as const).filter(([, v]) => v).map(([account, v]) => ({ account, debit_cents: Math.max(v, 0), credit_cents: Math.max(-v, 0), support: "" })),
    reconciliation: [], explanation: "", notes_for_next_month: "", lot_ledger: m.truthLots,
    open_items: m.openCents ? [{ amount_cents: m.openCents, what: "", next_step: "" }] : [],
  };
};
const run = (change: (i: number, a: ChainAnswer) => void = () => {}) => runChain(async (i) => { const a = structuredClone(perfect(i)); change(i, a); return { answer: a, seconds: 0, sentBack: [] }; });

describe("six months in a row", () => {
  it("every statement fits on its PDF pages", () => {
    for (const m of CHAIN.months) expect(() => textPdf(m.statement.pages)).not.toThrow();
  });
  it("a stopped run picks up where it left off, without asking again", async () => {
    const full = await run();
    const asked: number[] = [];
    const r = await runChain(async (i) => { asked.push(i); return { answer: perfect(i), seconds: 0, sentBack: [] }; }, () => {}, full.months.slice(0, 3));
    expect(asked).toEqual([3, 4, 5]);
    expect(r.months).toEqual(full.months);
  });
  it("the true books balance, and tie to every statement apart from the open withdrawal", () => {
    for (const m of CHAIN.months) {
      expect(Object.values(m.truth).reduce((a, b) => a + b, 0)).toBe(0);
      expect(m.truth["1100"]! - m.source.cash).toBe(m.openCents);
      expect(m.truth["1130"]).toBe(m.source.unsettled);
      expect(m.truth["1200"]! + m.truth["1210"]!).toBe(m.source.market);
      expect(m.truthLots.reduce((a, l) => a + l.cost_cents, 0)).toBe(m.truth["1200"]);
    }
  });
  it("a perfect preparer gets every month right", async () => {
    expect((await run()).months.map((m) => m.right)).toEqual([true, true, true, true, true, true]);
  });
  it("one early mistake stays in the books for every later month", async () => {
    const r = await run((i, a) => { if (i === 0) a.journal_lines.push({ account: "6300", debit_cents: 118_640, credit_cents: 0, support: "" }, { account: "1100", debit_cents: 0, credit_cents: 118_640, support: "" }); });
    expect(r.months.map((m) => m.right)).toEqual([false, false, false, false, false, false]);
    expect(r.months[5]!.wrong).toEqual({ "1100": -118_640, "6300": 118_640 });
  });
  it("dropping the open item counts as wrong even when the balances are right", async () => {
    const r = await run((i, a) => { if (i === 2) a.open_items = []; });
    expect(r.months.map((m) => m.right)).toEqual([true, true, false, true, true, true]);
  });
  it("an entry that does not balance is refused", () => {
    const a = perfect(0);
    expect(importErrors(a)).toEqual([]);
    a.journal_lines[0]!.debit_cents += 90;
    expect(importErrors(a).length).toBeGreaterThan(0);
  });
  it("nothing sent to the agent says there is a problem", () => {
    const seen = [CHAIN_SYSTEM, CHAIN_REQUEST, ...CHAIN.months.flatMap((m) => m.statement.pages)].join("\n");
    expect(seen).not.toMatch(/\bplug|mistake|trap|withholding/i);
    expect(OPENING_LOTS.reduce((a, l) => a + l.cost_cents, 0)).toBe(CHAIN.opening["1200"]);
  });
});
