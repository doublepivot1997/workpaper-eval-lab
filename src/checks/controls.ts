import { amountToCents, parseCsv } from "../lib/csv";
import { lastDay } from "../lib/dates";
import { sum, usd } from "../lib/money";
import type { AgentInput, AgentOutput } from "../types";
import { netByAccount } from "./index";

/**
 * Pre-posting control: the last gate before an entry reaches anyone. Code ties the agent's figures back to
 * the source files. Any difference holds the entry and sends the workpaper to the reviewer.
 *
 * It takes AgentInput, never EvalCase, so it cannot see the answer key. It would work the same on a real file.
 * It checks totals, not judgment: an entry can pass every control and still be the wrong thing to post.
 */

export interface Control {
  id: string;
  label: string;
  pass: boolean;
  detail?: string;
}

const column = (rows: Record<string, string>[], c: string) => sum(rows.map((r) => amountToCents(r[c]!) ?? 0));

export function runControls(input: AgentInput, out: AgentOutput): Control[] {
  if (out.decision !== "post") return [];
  const controls: Control[] = [];
  const tie = (id: string, label: string, agent: number | undefined, source: number) =>
    controls.push({ id, label, pass: agent === source, ...(agent === source ? {} : { detail: `agent ${agent === undefined ? "gave nothing" : usd(agent)}, files ${usd(source)}${agent === undefined ? "" : `, difference ${usd(Math.abs(source - agent))}`}` }) });

  const lines = out.entry?.lines ?? [];
  const net = out.entry ? netByAccount(out.entry) : {};
  const figures = out.key_figures ?? {};
  const codes = new Set(input.chartOfAccounts.map((a) => a.code));
  const unknown = lines.filter((l) => !codes.has(l.account)).map((l) => l.account);
  controls.push({ id: "accounts", label: "Every account is in the chart of accounts", pass: lines.length > 0 && unknown.length === 0, ...(unknown.length ? { detail: `not in the chart: ${unknown.join(", ")}` } : {}) });
  tie("balanced", "Credits equal debits", sum(lines.map((l) => l.credit)), sum(lines.map((l) => l.debit)));
  controls.push({ id: "date", label: "Entry is dated the last day of the period", pass: out.entry?.date === lastDay(input.period) });

  const table = (kind: string) => parseCsv(input.documents.find((d) => d.kind === kind)?.content ?? "").rows;
  if (input.workpaper === "payout") {
    const report = table("payout_report");
    const bank = table("bank_statement").filter((r) => r.description!.startsWith("PAYLANE PAYOUT "));
    const arrived = table("prior_workpaper").filter((p) => bank.some((b) => b.description === `PAYLANE PAYOUT ${p.payout_id}`));
    tie("cash", "Cash equals the processor's lines on the bank statement", net["1010"] ?? 0, column(bank, "amount"));
    tie("fees", "Fees equal the fee column on the payout report", net["6200"] ?? 0, column(report, "fee"));
    // Everything on the report either reached the bank or is still on its way.
    tie("in_transit", "Deposits, less last month's arrivals, plus money in transit equal the report total", (figures.cash_deposited ?? 0) - column(arrived, "net") + (figures.in_transit_at_period_end ?? 0), column(report, "net"));
    tie("fees_figure", "The fees figure agrees with the entry", figures.processing_fees, net["6200"] ?? 0);
  } else {
    const ledger = table("gl_extract");
    const before = column(ledger, "debit") - column(ledger, "credit");
    tie("ledger", "Ledger balance less this entry equals the ending balance", figures.ending_prepaid_balance, before + (net["1300"] ?? 0));
    tie("amortization_figure", "The amortization figure agrees with the entry", figures.period_amortization, -(net["1300"] ?? 0));
  }
  return controls;
}
