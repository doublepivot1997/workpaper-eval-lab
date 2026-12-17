import { z } from "zod";
import { CloseAnswer } from "../close/types";

/** What the second version of the agent hands back, and how a reviewer's choice finishes it. The scoring relies on this file. */

const { journal_lines, reconciliation } = CloseAnswer.shape;
export const CarefulAnswer = CloseAnswer.extend({
  close_calls: z.array(z.object({
    question: z.string(),
    options: z.array(z.object({ treatment: z.string(), journal_lines, reconciliation, evidence_for: z.array(z.string()), evidence_against: z.array(z.string()) })),
    would_settle_it: z.string(),
  })),
  rules_used: z.array(z.object({ rule: z.string(), why_it_fits: z.string() })),
});
export type CarefulAnswer = z.infer<typeof CarefulAnswer>;

/** The finished workpaper once the reviewer has picked one treatment for each close call. */
export function settle(a: CarefulAnswer, choices: number[]): CloseAnswer {
  const picked = a.close_calls.map((c, i) => {
    const o = c.options[choices[i] ?? -1];
    if (!o) throw new Error(`No treatment was chosen for: ${c.question}`);
    return o;
  });
  const recon = new Map(a.reconciliation.map((r) => [r.account, r]));
  for (const o of picked) for (const r of o.reconciliation) recon.set(r.account, r);
  return { journal_lines: [...a.journal_lines, ...picked.flatMap((o) => o.journal_lines)], reconciliation: [...recon.values()], open_items: a.open_items, explanation: a.explanation };
}

/** Every combination of treatments the reviewer could pick. One, the agent's own, when there is no close call. */
export function choicesOf(a: CarefulAnswer): number[][] {
  return a.close_calls.reduce<number[][]>((all, c) => all.flatMap((x) => c.options.map((_, i) => [...x, i])), [[]]);
}
