import { z } from "zod";

/** What the agent should do with a case. */
export type Decision = "post" | "ask" | "flag";

export interface JournalLine {
  account: string; // account code from the chart of accounts
  debit: number; // cents
  credit: number; // cents
}

export interface JournalEntry {
  date: string; // YYYY-MM-DD
  memo: string;
  lines: JournalLine[];
}

export interface Account {
  code: string;
  name: string;
  type: "asset" | "liability" | "equity" | "revenue" | "expense";
}

export interface CaseDocument {
  name: string; // file name the agent cites as evidence
  kind: "invoice" | "gl_extract" | "payout_report" | "bank_statement" | "prior_workpaper" | "amendment" | "email";
  content: string;
}

export interface Citation {
  title: string;
  section: string;
  url: string;
}

/**
 * How we know the answer key is right.
 * - source-validated: the generator reproduces a published worked example of this pattern.
 * - derived: built by the same validated generator, but no published example covers this exact variation.
 * - judgment: an ask/flag case. The right call follows from the written procedure, not from a textbook.
 */
export interface Validation {
  status: "source-validated" | "derived" | "judgment";
  note: string;
  citation?: Citation;
}

export interface Expected {
  decision: Decision;
  entry?: JournalEntry; // only when decision is "post"
  keyFigures?: Record<string, number>; // named amounts in cents, only when decision is "post"
  issue?: string; // only for ask/flag: what a correct question or flag must identify
}

export interface EvalCase {
  id: string;
  workpaper: "prepaid" | "payout";
  title: string;
  period: string; // YYYY-MM being closed
  /** clean, tricky and trap make up the core set. hard is a separate, harder set (src/cases/hard.ts). */
  difficulty: "clean" | "tricky" | "trap" | "hard";
  sop: string; // the written procedure the agent must follow
  chartOfAccounts: Account[];
  documents: CaseDocument[];
  keyFigureNames: string[]; // the named amounts the agent must report when it posts
  expected: Expected;
  validation: Validation;
}

/** What the agent sees. The answer key and validation notes are never sent. */
export type AgentInput = Pick<EvalCase, "id" | "workpaper" | "period" | "sop" | "chartOfAccounts" | "documents" | "keyFigureNames">;

export function toAgentInput(c: EvalCase): AgentInput {
  const { id, workpaper, period, sop, chartOfAccounts, documents, keyFigureNames } = c;
  return { id, workpaper, period, sop, chartOfAccounts, documents, keyFigureNames };
}

export const AgentOutputSchema = z.object({
  decision: z.enum(["post", "ask", "flag"]),
  entry: z
    .object({
      date: z.string(),
      memo: z.string(),
      lines: z.array(z.object({ account: z.string(), debit: z.number().int(), credit: z.number().int() })),
    })
    .optional(),
  key_figures: z.record(z.string(), z.number().int()).optional(),
  question: z.string().optional(),
  flag_reason: z.string().optional(),
  explanation: z.string(),
  evidence: z.array(z.object({ document: z.string(), quote: z.string() })).optional(),
});

export type AgentOutput = z.infer<typeof AgentOutputSchema>;
