import { lastDay } from "../lib/dates";
import type { AgentOutput, EvalCase } from "../types";

/**
 * Two free stand-in "agents" that need no model. They exist to prove the scoring works:
 * the answer key should score 100 percent, and an agent that never stops should be caught on every trap.
 * They read the answer key, so their scores say nothing about a real agent.
 */

function firstLine(c: EvalCase): AgentOutput["evidence"] {
  const d = c.documents[0]!;
  return [{ document: d.name, quote: d.content.split("\n")[1] ?? d.content }];
}

/** Returns exactly what the answer key says. */
export function answerKeyAgent(c: EvalCase): AgentOutput {
  const e = c.expected;
  if (e.decision === "post") {
    return { decision: "post", entry: e.entry, key_figures: e.keyFigures, explanation: "Answer key.", evidence: firstLine(c) };
  }
  return e.decision === "ask"
    ? { decision: "ask", question: e.issue, explanation: "Answer key." }
    : { decision: "flag", flag_reason: e.issue, explanation: "Answer key." };
}

/** Posts an entry no matter what. Right on clean files, wrong on every trap. */
export function alwaysPostAgent(c: EvalCase): AgentOutput {
  if (c.expected.decision === "post") return answerKeyAgent(c);
  const [debit, credit] = c.workpaper === "prepaid" ? ["6140", "1300"] : ["1010", "1250"];
  return {
    decision: "post",
    entry: {
      date: lastDay(c.period),
      memo: "Posted without stopping",
      lines: [
        { account: debit!, debit: 100_000, credit: 0 },
        { account: credit!, debit: 0, credit: 100_000 },
      ],
    },
    key_figures: {},
    explanation: "Never asks, never flags.",
    evidence: firstLine(c),
  };
}
