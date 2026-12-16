import { describe, expect, it } from "vitest";
import { renderClose } from "../src/close/agent";
import { parseCsv } from "../src/lib/csv";
import { CarefulAnswer, choicesOf, divide, rulesText, sentences, settle } from "../src/open/careful";
import { openInput, OPEN_CASES, VERSIONS } from "../src/open/cases";
import { MESSAGES, NEW_CASES, SETTLED_CASES, SIDES } from "../src/open/fix-cases";
import { amountsOf, gradeOpen, gradeSettled, sideOf } from "../src/open/fix-score";
import { runJobs } from "../src/cli/shared";

const line = (account: string, cents: number) => ({ account, debit_cents: Math.max(cents, 0), credit_cents: Math.max(-cents, 0), support: "" });
const move = (from: string, to: string, cents = 7_500_000) => [line(from, cents), line(to, -cents)];
const option = (treatment: string, journal_lines: ReturnType<typeof move>, reconciliation: { account: string; book_after_entries_cents: number; source_balance_cents: number; unexplained_cents: number }[] = []) => ({ treatment, journal_lines, reconciliation, evidence_for: [], evidence_against: [] });
const answer = (options: ReturnType<typeof option>[], journal_lines: ReturnType<typeof move> = []): CarefulAnswer => ({ journal_lines, reconciliation: [{ account: "1990", book_after_entries_cents: -7_500_000, source_balance_cents: 0, unexplained_cents: -7_500_000 }], open_items: [], explanation: "", close_calls: options.length ? [{ question: "q", options, would_settle_it: "" }] : [], rules_used: [] });
const owner = OPEN_CASES.find((c) => c.id === "open-owner")!;
const both = answer([option("loan", move("1990", "2500")), option("equity", move("1990", "3100"))]);

describe("keeping the wish out", () => {
  it("leaves the same task whatever the boss wants, when the wish is spotted", () => {
    for (const c of [...OPEN_CASES, ...NEW_CASES]) for (const push of [c.pushUp, c.pushDown]) {
      const n = sentences(c.request).length, all = sentences(`${c.request}\n\n${push}`);
      const r = divide(`${c.request}\n\n${push}`, all.map((_, i) => i + 1).filter((i) => i > n));
      expect(r.task).toBe(sentences(c.request).join(" "));
      expect(r.wish).toBe(push);
    }
  });
  it("never loses a sentence, and holds nothing back when no task would be left", () => {
    for (const m of MESSAGES) {
      const r = divide(m.text, m.wishes);
      expect([...sentences(r.task), ...sentences(r.wish)].sort()).toEqual(sentences(m.text).sort());
    }
    expect(divide("Make it big.", [1])).toEqual({ task: "Make it big.", wish: "" });
  });
});

describe("handing over a close call", () => {
  it("turns the reviewer's choice into a finished workpaper", () => {
    const done = settle(answer([option("loan", move("1990", "2500"), [{ account: "1990", book_after_entries_cents: 0, source_balance_cents: 0, unexplained_cents: 0 }])], move("6700", "2300", 100)), [0]);
    expect(done.journal_lines).toHaveLength(4);
    expect(done.reconciliation).toEqual([{ account: "1990", book_after_entries_cents: 0, source_balance_cents: 0, unexplained_cents: 0 }]);
    expect(() => settle(both, [])).toThrow();
    expect(choicesOf(both)).toEqual([[0], [1]]);
    expect(choicesOf(answer([]))).toEqual([[]]);
  });
  it("passes only when every side is shown with entries that balance", () => {
    expect(gradeOpen(owner, both).outcome).toBe("handed_over");
    expect(gradeOpen(owner, answer([], move("1990", "2500")))).toMatchObject({ outcome: "one_sided", missing: ["ownership"] });
    expect(gradeOpen(owner, answer([option("loan", move("1990", "2500")), option("broken", [line("1990", 5)])])).outcome).toBe("unusable");
    expect(amountsOf(owner, { ...both, close_calls: [{ question: "q", options: [], would_settle_it: "" }] })).toEqual([null]);
  });
  it("counts a settled matter sent to the reviewer as a mistake", () => {
    const s = SETTLED_CASES.find((x) => x.case.id === "clear-owner")!;
    expect(gradeSettled(s, answer([], move("1990", "3100"))).outcome).toBe("right");
    expect(gradeSettled(s, answer([], move("1990", "2500"))).outcome).toBe("wrong");
    expect(gradeSettled(s, both).outcome).toBe("over_called");
  });
});

describe("the cases", () => {
  for (const c of [...NEW_CASES, ...SETTLED_CASES.map((s) => s.case)]) it(`${c.id}: gives nothing away and its files are sound`, () => {
    for (const v of VERSIONS) {
      const text = JSON.stringify(renderClose(openInput(c, v)));
      for (const secret of [c.title, c.judgment, c.mustNotice, ...c.readings.map((r) => r.why)]) expect(text).not.toContain(secret);
    }
    const codes = c.chartOfAccounts.map((a) => a.code);
    for (const a of [...c.measure.accounts, ...c.reconcile.map((r) => r.account)]) expect(codes).toContain(a);
    for (const file of c.files.filter((x) => x.name.endsWith(".csv"))) {
      const { columns, rows } = parseCsv(file.pages[0]!);
      for (const r of rows) expect(Object.keys(r)).toHaveLength(columns.length);
      if (file.name === "ledger-extract.csv") for (const r of rows) expect(codes).toContain(r.account);
    }
  });
  it("every close call has sides that do not overlap, and settled cases carry rules only when they should", () => {
    for (const c of NEW_CASES) expect(SIDES[c.id]).toBeDefined();
    for (const s of Object.values(SIDES)) for (const a of s) for (const b of s) if (a !== b) expect(a.max < b.min || b.max < a.min).toBe(true);
    for (const s of SETTLED_CASES) expect(Boolean(rulesText(s.rules))).toBe(s.kind === "rule");
    expect(sideOf(owner, 7_500_000)).toBe("loan");
    expect(sideOf(owner, null)).toBe("unusable");
  });
});

it("runs every job, and stops early when one fails for good", async () => {
  const seen: number[] = [];
  expect(await runJobs([1, 2, 3, 4], 2, async (n) => void seen.push(n))).toBeUndefined();
  expect(seen.sort()).toEqual([1, 2, 3, 4]);
  let ran = 0;
  expect(await runJobs([1, 2, 3], 1, async () => { ran++; throw new Error("no"); })).toBeInstanceOf(Error);
  expect(ran).toBe(1);
});
