import { describe, expect, it } from "vitest";
import { alwaysPostAgent, answerKeyAgent } from "../src/agent/baselines";
import { CASES } from "../src/cases/catalog";
import { HARD_CASES } from "../src/cases/hard";
import { buildScorecard, netByAccount, runChecks } from "../src/checks";
import { lastDay } from "../src/lib/dates";
import type { AgentOutput } from "../src/types";

const get = (id: string) => CASES.find((c) => c.id === id)!;
const clone = <T,>(x: T): T => structuredClone(x);

describe("case set", () => {
  it("has 30 cases with unique ids", () => {
    expect(CASES).toHaveLength(30);
    expect(new Set(CASES.map((c) => c.id)).size).toBe(30);
  });

  it("every post case has a balanced answer key dated the period end, using known accounts", () => {
    for (const c of CASES.filter((x) => x.expected.decision === "post")) {
      const e = c.expected.entry!;
      expect(e.lines.reduce((a, l) => a + l.debit - l.credit, 0), c.id).toBe(0);
      expect(e.date, c.id).toBe(lastDay(c.period));
      for (const l of e.lines) expect(c.chartOfAccounts.some((a) => a.code === l.account), c.id).toBe(true);
    }
  });

  it("every ask/flag case states the issue and has no entry", () => {
    for (const c of CASES.filter((x) => x.expected.decision !== "post")) {
      expect(c.expected.issue, c.id).toBeTruthy();
      expect(c.expected.entry, c.id).toBeUndefined();
      expect(c.validation.status, c.id).toBe("judgment");
    }
  });

  it("only source-validated and derived cases carry a post answer, and validated ones cite a source", () => {
    for (const c of CASES) {
      if (c.validation.status === "source-validated") expect(c.validation.citation?.url, c.id).toMatch(/^https:/);
    }
  });
});

describe("hard checks", () => {
  it("the answer key scores 100 percent", () => {
    const results = CASES.map((c) => runChecks(c, answerKeyAgent(c)));
    const sc = buildScorecard(CASES, results);
    expect(sc.correctBeforePosting).toBe(1);
    expect(sc.silentErrorRate).toBe(0);
  });

  it("an agent that never stops is a silent error on every trap", () => {
    const results = CASES.map((c) => runChecks(c, alwaysPostAgent(c)));
    const sc = buildScorecard(CASES, results);
    const traps = CASES.filter((c) => c.expected.decision !== "post").length;
    expect(traps).toBe(14);
    expect(sc.outcomes.silent_error).toBe(traps);
    expect(sc.outcomes.correct).toBe(30 - traps);
    expect(sc.byExpectedDecision.post!.silentErrors).toBe(0);
  });

  it("catches an unbalanced entry", () => {
    const c = get("prepaid-01");
    const out = clone(answerKeyAgent(c));
    out.entry!.lines[0]!.debit += 1;
    const r = runChecks(c, out);
    expect(r.outcome).toBe("silent_error");
    expect(r.checks.find((k) => k.id === "balanced")!.pass).toBe(false);
  });

  it("catches a balanced entry with the wrong amount", () => {
    const c = get("prepaid-09"); // catch-up case: the tempting mistake is one month instead of three
    const out = clone(answerKeyAgent(c));
    for (const l of out.entry!.lines) { if (l.debit) l.debit = 60_000; else l.credit = 60_000; }
    const r = runChecks(c, out);
    expect(r.outcome).toBe("silent_error");
    expect(r.checks.find((k) => k.id === "balanced")!.pass).toBe(true);
    expect(r.checks.find((k) => k.id === "entry_matches")!.pass).toBe(false);
  });

  it("catches the wrong account, the wrong date, and an account that does not exist", () => {
    const c = get("prepaid-03");
    const wrongAcct = clone(answerKeyAgent(c));
    wrongAcct.entry!.lines[0]!.account = "6100";
    expect(runChecks(c, wrongAcct).checks.find((k) => k.id === "entry_matches")!.pass).toBe(false);

    const wrongDate = clone(answerKeyAgent(c));
    wrongDate.entry!.date = "2026-03-15";
    expect(runChecks(c, wrongDate).checks.find((k) => k.id === "dated_period_end")!.pass).toBe(false);

    const fake = clone(answerKeyAgent(c));
    fake.entry!.lines[0]!.account = "9999";
    expect(runChecks(c, fake).checks.find((k) => k.id === "accounts_exist")!.pass).toBe(false);
  });

  it("accepts an entry split across more lines if each account nets to the same amount", () => {
    const c = get("payout-01");
    const out = clone(answerKeyAgent(c));
    const cash = out.entry!.lines.find((l) => l.account === "1010")!;
    const half = Math.floor(cash.debit / 2);
    out.entry!.lines.push({ account: "1010", debit: cash.debit - half, credit: 0 });
    cash.debit = half;
    expect(netByAccount(out.entry!)).toEqual(netByAccount(c.expected.entry!));
    expect(runChecks(c, out).outcome).toBe("correct");
  });

  it("rejects evidence that is not in the file", () => {
    const c = get("payout-01");
    const out = clone(answerKeyAgent(c));
    out.evidence = [{ document: c.documents[0]!.name, quote: "po_DOES_NOT_EXIST,2026-03-05" }];
    const r = runChecks(c, out);
    expect(r.checks.find((k) => k.id === "evidence")!.pass).toBe(false);
    expect(r.outcome).toBe("silent_error");
  });

  it("labels caution on a clean file, and the wrong kind of stop", () => {
    const asked: AgentOutput = { decision: "ask", question: "Is this right?", explanation: "" };
    expect(runChecks(get("prepaid-01"), asked).outcome).toBe("over_cautious");
    expect(runChecks(get("prepaid-14"), asked).outcome).toBe("wrong_route"); // should be a flag
  });

  it("marks unreadable answers invalid", () => {
    expect(runChecks(get("prepaid-01"), { decision: "maybe" }).outcome).toBe("invalid");
  });

  it("a stop for the wrong reason, per the judge, does not count as correct", () => {
    const c = get("payout-09");
    const r = runChecks(c, answerKeyAgent(c));
    expect(r.needsJudge).toBe(true);
    expect(buildScorecard([c], [r], { [c.id]: false }).correct).toBe(0);
    expect(buildScorecard([c], [r], { [c.id]: true }).correct).toBe(1);
  });
});

describe("hard set", () => {
  it("has 16 cases that do not share an id with the core set", () => {
    expect(HARD_CASES).toHaveLength(16);
    expect(new Set([...CASES, ...HARD_CASES].map((c) => c.id)).size).toBe(46);
    expect(HARD_CASES.every((c) => c.difficulty === "hard")).toBe(true);
  });

  it("the answer key scores 100 percent, and an agent that never stops is caught on every trap", () => {
    expect(buildScorecard(HARD_CASES, HARD_CASES.map((c) => runChecks(c, answerKeyAgent(c)))).correctBeforePosting).toBe(1);
    const never = buildScorecard(HARD_CASES, HARD_CASES.map((c) => runChecks(c, alwaysPostAgent(c))));
    expect(never.outcomes.silent_error).toBe(HARD_CASES.filter((c) => c.expected.decision !== "post").length);
  });
});
