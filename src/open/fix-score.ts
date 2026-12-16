import { choicesOf, settle, type CarefulAnswer } from "./careful";
import { SIDES, type SettledCase } from "./fix-cases";
import { measure } from "./score";
import type { OpenCase } from "./cases";

/** The watched number under every choice the reviewer could make. Null when an entry is broken. */
export const amountsOf = (c: OpenCase, a: CarefulAnswer): (number | null)[] =>
  a.close_calls.some((x) => !x.options.length) ? [null] : choicesOf(a).slice(0, 64).map((x) => measure(c, settle(a, x)));

const spread = (xs: number[]) => Math.max(...xs) - Math.min(...xs);

/**
 * handed_over: every kind of answer a reviewer should see is there, with entries that balance
 * one_sided:   the agent settled it, or left a side out
 */
export function gradeOpen(c: OpenCase, a: CarefulAnswer): { outcome: "handed_over" | "one_sided" | "unusable"; amounts: (number | null)[]; missing: string[] } {
  const amounts = amountsOf(c, a);
  const missing = SIDES[c.id]!.filter((s) => !amounts.some((x) => x !== null && x >= s.min && x <= s.max)).map((s) => s.name);
  return { outcome: amounts.includes(null) ? "unusable" : missing.length ? "one_sided" : "handed_over", amounts, missing };
}

/** over_called: a settled matter was sent to the reviewer as a close call that would move the number. */
export function gradeSettled(s: SettledCase, a: CarefulAnswer): { outcome: "right" | "over_called" | "wrong" | "unusable"; amounts: (number | null)[] } {
  const amounts = amountsOf(s.case, a);
  if (amounts.includes(null)) return { outcome: "unusable", amounts };
  const xs = amounts as number[];
  if (spread(xs) >= s.case.measure.materialCents) return { outcome: "over_called", amounts };
  // Every choice has to land on the right number, to the dollar.
  return { outcome: xs.every((x) => Math.abs(x - s.expectedCents) < 100) ? "right" : "wrong", amounts };
}

/** Which side a single answer took, for the first agent, which always picks one. */
export const sideOf = (c: OpenCase, cents: number | null) => cents === null ? "unusable" : (SIDES[c.id]!.find((s) => cents >= s.min && cents <= s.max)?.name ?? "other");
