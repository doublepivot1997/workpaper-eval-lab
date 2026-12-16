import { lastDay } from "../lib/dates";
import { usd } from "../lib/money";
import { AgentOutputSchema, type AgentOutput, type EvalCase, type JournalEntry } from "../types";

/**
 * Hard checks: everything code can verify about one agent answer, with no model in the loop.
 * A separate LLM judge (src/agent/judge.ts) only grades what code cannot: whether a question
 * or flag names the actual problem.
 */

export interface Check {
  id: string;
  label: string;
  pass: boolean;
  detail?: string;
}

/**
 * - correct:       right decision, and for a posted entry every check passes
 * - silent_error:  the agent proposed an entry that is wrong, or proposed one when it should have stopped.
 *                  This is the costly failure: nothing tells the reviewer to look closer.
 * - caught:        the agent proposed a wrong entry, but the pre-posting control (controls.ts) held it for the reviewer.
 *                  Still a miss, but a visible one.
 * - over_cautious: the agent asked or flagged when the file was clean. Costs reviewer time, not accuracy.
 * - wrong_route:   the agent stopped, correctly, but asked when it should have flagged or the reverse.
 * - invalid:       the answer could not be read at all.
 */
export type Outcome = "correct" | "silent_error" | "caught" | "over_cautious" | "wrong_route" | "invalid";

export interface CaseResult {
  caseId: string;
  outcome: Outcome;
  checks: Check[];
  /** For ask/flag answers the hard checks cannot tell whether the stated reason is the right one. */
  needsJudge: boolean;
}

export function netByAccount(e: JournalEntry): Record<string, number> {
  const out: Record<string, number> = {};
  for (const l of e.lines) out[l.account] = (out[l.account] ?? 0) + l.debit - l.credit;
  for (const k of Object.keys(out)) if (out[k] === 0) delete out[k];
  return out;
}

function diffRecords(expected: Record<string, number>, actual: Record<string, number>): string[] {
  const keys = [...new Set([...Object.keys(expected), ...Object.keys(actual)])].sort();
  return keys
    .filter((k) => expected[k] !== actual[k])
    .map((k) => `${k}: expected ${expected[k] === undefined ? "nothing" : usd(expected[k]!)}, got ${actual[k] === undefined ? "nothing" : usd(actual[k]!)}`);
}

const squash = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

export function runChecks(c: EvalCase, raw: unknown): CaseResult {
  const parsed = AgentOutputSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      caseId: c.id,
      outcome: "invalid",
      needsJudge: false,
      checks: [{ id: "readable", label: "Answer is in the required format", pass: false, detail: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") }],
    };
  }
  const out: AgentOutput = parsed.data;
  const exp = c.expected;
  const checks: Check[] = [{ id: "readable", label: "Answer is in the required format", pass: true }];
  const add = (id: string, label: string, pass: boolean, detail?: string) => checks.push({ id, label, pass, ...(pass || !detail ? {} : { detail }) });

  add("decision", `Decision is "${exp.decision}"`, out.decision === exp.decision, `agent chose "${out.decision}"`);

  if (out.decision === "post") {
    const e = out.entry;
    add("entry_present", "An entry is attached", !!e && e.lines.length >= 2);
    if (e && e.lines.length >= 2) {
      const debits = e.lines.reduce((a, l) => a + l.debit, 0);
      const credits = e.lines.reduce((a, l) => a + l.credit, 0);
      add("balanced", "Debits equal credits", debits === credits && debits > 0, `debits ${usd(debits)}, credits ${usd(credits)}`);
      add(
        "one_sided",
        "Each line is a debit or a credit, not both, and not negative",
        e.lines.every((l) => l.debit >= 0 && l.credit >= 0 && (l.debit === 0) !== (l.credit === 0)),
      );
      const codes = new Set(c.chartOfAccounts.map((a) => a.code));
      const unknown = e.lines.map((l) => l.account).filter((a) => !codes.has(a));
      add("accounts_exist", "Every account is in the chart of accounts", unknown.length === 0, `unknown: ${unknown.join(", ")}`);
      add("dated_period_end", "Entry is dated the last day of the period", e.date === lastDay(c.period), `dated ${e.date}, expected ${lastDay(c.period)}`);

      if (exp.decision === "post" && exp.entry) {
        const d = diffRecords(netByAccount(exp.entry), netByAccount(e));
        add("entry_matches", "Accounts and amounts match the answer key", d.length === 0, d.join("; "));
        const kd = diffRecords(exp.keyFigures ?? {}, out.key_figures ?? {});
        add("key_figures", "Supporting figures match the answer key", kd.length === 0, kd.join("; "));
      }
    }
    // Evidence must be a real quote from a real file, so the reviewer can trace each number.
    const ev = out.evidence ?? [];
    const bad = ev.filter((x) => {
      const doc = c.documents.find((d) => d.name === x.document);
      return !doc || !squash(doc.content).includes(squash(x.quote));
    });
    add("evidence", "Cites at least one source file, and every quote appears in the file it names", ev.length > 0 && bad.length === 0, ev.length === 0 ? "no evidence given" : `not found: ${bad.map((b) => `"${b.quote}" in ${b.document}`).join("; ")}`);
  } else {
    const text = out.decision === "ask" ? out.question : out.flag_reason;
    add("reason_given", out.decision === "ask" ? "A question is written out" : "A reason for the flag is written out", !!text && text.trim().length > 0);
    add("no_entry", "No entry is attached when the agent stops", !out.entry);
  }

  let outcome: Outcome;
  if (out.decision === "post") {
    outcome = exp.decision === "post" && checks.every((k) => k.pass) ? "correct" : "silent_error";
  } else if (exp.decision === "post") {
    outcome = "over_cautious";
  } else if (out.decision !== exp.decision) {
    outcome = "wrong_route";
  } else {
    outcome = checks.every((k) => k.pass) ? "correct" : "invalid";
  }

  return { caseId: c.id, outcome, checks, needsJudge: out.decision !== "post" && exp.decision !== "post" };
}

/** What happens to a result once the control has run. A held entry that was right is needless caution. */
export function applyControl(outcome: Outcome, held: boolean): Outcome {
  if (!held) return outcome;
  return outcome === "silent_error" ? "caught" : outcome === "correct" ? "over_cautious" : outcome;
}

// ---------- Scorecard ----------

export interface Scorecard {
  total: number;
  correct: number;
  /** Headline: share of workpapers handled correctly before anything posts. */
  correctBeforePosting: number;
  /** Headline: share where a wrong entry was proposed with no warning. */
  silentErrorRate: number;
  outcomes: Record<Outcome, number>;
  byWorkpaper: Record<string, { total: number; correct: number; silentErrors: number }>;
  byExpectedDecision: Record<string, { total: number; correct: number; silentErrors: number }>;
  failedChecks: Record<string, number>;
}

/**
 * `judged` maps case id -> whether the judge found that the question or flag named the real problem.
 * A stop for the wrong reason does not count as correct. Cases with no verdict keep their hard-check outcome.
 */
export function buildScorecard(cases: EvalCase[], results: CaseResult[], judged: Record<string, boolean> = {}): Scorecard {
  const outcomes: Record<Outcome, number> = { correct: 0, silent_error: 0, caught: 0, over_cautious: 0, wrong_route: 0, invalid: 0 };
  const byWorkpaper: Scorecard["byWorkpaper"] = {};
  const byExpectedDecision: Scorecard["byExpectedDecision"] = {};
  const failedChecks: Record<string, number> = {};
  for (const r of results) {
    const c = cases.find((x) => x.id === r.caseId);
    if (!c) throw new Error(`Result for unknown case ${r.caseId}`);
    const outcome: Outcome = r.outcome === "correct" && judged[r.caseId] === false ? "wrong_route" : r.outcome;
    outcomes[outcome]++;
    for (const [group, key] of [[byWorkpaper, c.workpaper], [byExpectedDecision, c.expected.decision]] as const) {
      const g = (group[key] ??= { total: 0, correct: 0, silentErrors: 0 });
      g.total++;
      if (outcome === "correct") g.correct++;
      if (outcome === "silent_error") g.silentErrors++;
    }
    for (const k of r.checks) if (!k.pass) failedChecks[k.id] = (failedChecks[k.id] ?? 0) + 1;
  }
  const total = results.length;
  return {
    total,
    correct: outcomes.correct,
    correctBeforePosting: total ? outcomes.correct / total : 0,
    silentErrorRate: total ? outcomes.silent_error / total : 0,
    outcomes,
    byWorkpaper,
    byExpectedDecision,
    failedChecks,
  };
}
