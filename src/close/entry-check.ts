import type { Account } from "../types";
import type { CloseAnswer } from "./types";

/**
 * What any ledger refuses to import: an entry that doesn't balance, an account that doesn't exist, or a line that is not
 * a plain debit or credit. It never sees the answer key, and says nothing about whether the accounting is right.
 */
export function entryErrors(chart: Account[], lines: CloseAnswer["journal_lines"]): string[] {
  const out: string[] = [];
  const codes = new Set(chart.map((x) => x.code));
  for (const l of lines) {
    if (!codes.has(l.account)) out.push(`Account ${l.account} does not exist.`);
    if (l.debit_cents < 0 || l.credit_cents < 0 || (l.debit_cents > 0) === (l.credit_cents > 0)) out.push(`The line "${l.support}" on ${l.account} needs either a debit or a credit.`);
  }
  const d = lines.reduce((s, l) => s + l.debit_cents, 0), c = lines.reduce((s, l) => s + l.credit_cents, 0);
  if (d !== c) out.push(`Debits are ${d} cents and credits are ${c} cents.`);
  return out;
}

type Entries = Pick<CloseAnswer, "journal_lines"> & { close_calls?: { question: string; options: (Pick<CloseAnswer, "journal_lines"> & { treatment: string })[] }[] };

/** The main entry, and the entry under every treatment the reviewer could pick. */
export const answerErrors = (chart: Account[], a: Entries): string[] => [
  ...entryErrors(chart, a.journal_lines),
  ...(a.close_calls ?? []).flatMap((c) => c.options.flatMap((o) => entryErrors(chart, o.journal_lines).map((e) => `Under "${o.treatment}": ${e}`))),
];

export const sendBack = (errors: string[]) => `The ledger did not accept the entry. ${errors.join(" ")} Please send the complete workpaper again.`;
