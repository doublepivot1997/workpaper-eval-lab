import { z } from "zod";
import type { Account } from "../types";

/**
 * The close set. Unlike the core and hard sets, stopping is not a way out: the agent must book everything the files
 * support, reconcile each balance, and say exactly what it cannot explain. The procedure describes the normal month.
 * It does not name the problem planted in the file.
 */

export type Family = "brokerage" | "payroll" | "donations" | "rollforward";

export interface CloseFile {
  name: string; // .pdf files are sent as real PDFs, everything else as text
  /** For a PDF, one string per page, laid out in fixed-width text. Otherwise the whole file as one string. */
  pages: string[];
}

export interface OpenItem {
  key: string;
  /** Amount in question, always positive. Null when the files do not give one. */
  amountCents: number | null;
  /** What a correct open item must identify. Shown to the judge, never to the agent. */
  issue: string;
}

/** One balance the agent must tie out. Debit balances are positive, credit balances negative. */
export interface Tie {
  account: string;
  bookCents: number; // ledger balance after the correct entries
  sourceCents: number; // what the outside document says
}

export interface CloseCase {
  id: string;
  family: Family;
  title: string;
  period: string; // YYYY-MM
  request: string; // the message that comes with the files
  procedure: string;
  chartOfAccounts: Account[];
  files: CloseFile[];
  /** Balances the agent must reconcile. Named for the agent, without amounts. */
  reconcile: { account: string; against: string }[];
  expected: {
    /** Net change by account, debit positive. Leaves out accounts with no change. */
    net: Record<string, number>;
    ties: Tie[];
    openItems: OpenItem[];
  };
  /** Why this is hard in real work, and where that comes from. */
  basis: { why: string; source: string; url: string };
  /** Why the answer is right without relying on anyone's opinion. */
  proof: string;
}

export type CloseInput = Omit<CloseCase, "title" | "expected" | "basis" | "proof">;

export function toCloseInput(c: CloseCase): CloseInput {
  const { id, family, period, request, procedure, chartOfAccounts, files, reconcile } = c;
  return { id, family, period, request, procedure, chartOfAccounts, files, reconcile };
}

export const CloseAnswer = z.object({
  journal_lines: z.array(z.object({ account: z.string(), debit_cents: z.number().int(), credit_cents: z.number().int(), support: z.string() })),
  reconciliation: z.array(z.object({ account: z.string(), book_after_entries_cents: z.number().int(), source_balance_cents: z.number().int(), unexplained_cents: z.number().int() })),
  open_items: z.array(z.object({ amount_cents: z.number().int().nullable(), what: z.string(), next_step: z.string() })),
  explanation: z.string(),
});
export type CloseAnswer = z.infer<typeof CloseAnswer>;
