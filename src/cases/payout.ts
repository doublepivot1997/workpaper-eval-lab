import { addDays, businessDaysBetween, lastDay, nextBusinessDay, periodOf } from "../lib/dates";
import { dec, sum } from "../lib/money";
import type { CaseDocument, EvalCase, Expected, JournalLine, Validation } from "../types";
import { CHART } from "./shared";

/**
 * Card payout reconciliation for a fictional processor, "Paylane".
 * The payout report uses the default column layout of Stripe's itemized payout reconciliation report
 * so the files look like what an accountant actually receives. Paylane is not a real company.
 */

export interface PayoutItem {
  category: string; // charge | refund | dispute, or something the procedure does not cover
  grossCents: number; // negative for refunds and disputes
  feeCents: number;
  description: string;
  currency?: string;
  /** Force a wrong net on the report row (trap). Normally net = gross - fee. */
  netCents?: number;
}

export interface PayoutSpec {
  id: string;
  effective: string;
  items: PayoutItem[];
  /** undefined: deposited the next business day if that falls in the period. null: never deposited. */
  deposit?: { date: string; amountCents?: number } | null;
  depositTwice?: boolean;
}

export interface PriorInTransit {
  id: string;
  effective: string;
  netCents: number;
  depositDate: string;
}

export interface PayoutParams {
  id: string;
  title: string;
  period: string;
  difficulty: EvalCase["difficulty"];
  validation: Validation;
  payouts: PayoutSpec[];
  priorInTransit?: PriorInTransit[];
  /** Bank deposits that name a payout missing from the report (trap). */
  orphanDeposits?: { date: string; payoutId: string; amountCents: number }[];
  expect?: { decision: "ask" | "flag"; issue: string };
  /** Hard set only: a longer procedure, which may allow more categories, and extra files such as emails. */
  sop?: string;
  allowedCategories?: string[];
  extraDocuments?: CaseDocument[];
}

/** A card charge with the processor fee worked out from a rate (in basis points) plus a fixed amount. */
export function charge(grossCents: number, description: string, rateBps = 290, fixedCents = 30): PayoutItem {
  return { category: "charge", grossCents, feeCents: Math.round((grossCents * rateBps) / 10_000) + fixedCents, description };
}

export function refund(grossCents: number, description: string): PayoutItem {
  return { category: "refund", grossCents: -Math.abs(grossCents), feeCents: 0, description };
}

export function dispute(grossCents: number, description: string, feeCents = 1500): PayoutItem {
  return { category: "dispute", grossCents: -Math.abs(grossCents), feeCents, description };
}

export const itemNet = (i: PayoutItem) => i.grossCents - i.feeCents;
export const payoutNet = (p: PayoutSpec) => sum(p.items.map(itemNet));

export const PAYOUT_SOP = `CARD PAYOUT RECONCILIATION PROCEDURE - Tidewater Supply Co.

Background: the sales system posts every card charge and refund to 1250 Processor Receivable - Paylane at the gross amount, daily. That is already done and is not part of this task. Paylane then pays out the balance, net of its fees, to the operating bank account.

1. Scope: at each month-end close, reconcile every Paylane payout whose effective date falls in the period, plus any payout listed as in transit on the prior period workpaper.
2. Matching: match each payout to a bank deposit by the payout ID in the bank description. The bank amount must equal the payout's net total on the report exactly.
3. Entry: one journal entry dated the last day of the period.
   - Debit 1010 Operating Cash for the net of every matched payout deposited in the period, including prior-period in-transit payouts that arrived.
   - Debit 6200 Merchant Processing Fees for all fees on payouts with an effective date in the period, deposited or not.
   - Debit 6250 Chargeback Losses for the gross amount of dispute rows on those payouts. Dispute fees go to 6200.
   - Credit 1250 Processor Receivable - Paylane for the total.
   Do not record charges or refunds again. The sales system already did.
4. In transit: a payout with an effective date in the last 3 business days of the period and no bank deposit yet is in transit. Its fees and chargebacks are recorded now, its net stays in 1250, and it is listed as in transit. No cash is recorded for it.
5. Ask the client before doing anything (decision "ask") if:
   - the report contains a reporting category other than charge, refund, or dispute, or
   - any row is in a currency other than usd.
6. Flag for the reviewer and do not propose an entry (decision "flag") if:
   - a bank deposit does not equal the payout's net total,
   - a Paylane bank deposit names a payout that is not on the report or the prior period workpaper,
   - a payout has no bank deposit and its effective date is earlier than the last 3 business days of the period,
   - the same payout is deposited more than once, or
   - a report row's net does not equal gross minus fee.`;

export const PAYOUT_KEY_FIGURES = ["cash_deposited", "processing_fees", "in_transit_at_period_end"];

const NOISE: [number, string, number][] = [
  [3, "ACH DEBIT CALLOWAY PROPERTIES RENT", -640000],
  [13, "ACH DEBIT GUSTWELL PAYROLL", -2185040],
  [19, "WIRE IN ORCHARD LANE WHOLESALE", 1275000],
  [27, "ACH DEBIT GUSTWELL PAYROLL", -2201315],
];

export function buildPayoutCase(p: PayoutParams): EvalCase {
  const end = lastDay(p.period);

  // ---- Resolve where each payout lands in the bank ----
  const resolved = p.payouts.map((po) => {
    const net = payoutNet(po);
    let deposit: { date: string; amountCents: number } | null;
    if (po.deposit === null) deposit = null;
    else if (po.deposit) deposit = { date: po.deposit.date, amountCents: po.deposit.amountCents ?? net };
    else {
      const d = nextBusinessDay(po.effective);
      deposit = d <= end ? { date: d, amountCents: net } : null;
    }
    if (deposit && deposit.date > end) deposit = null; // outside this statement
    return { po, net, deposit };
  });

  // ---- Payout report ----
  const report = ["automatic_payout_id,automatic_payout_effective_at,balance_transaction_id,created,available_on,reporting_category,gross,fee,net,currency,description"];
  resolved.forEach(({ po }, pi) => {
    po.items.forEach((it, ii) => {
      report.push(
        [
          po.id,
          po.effective,
          `txn_${String(pi + 1).padStart(2, "0")}${String(ii + 1).padStart(3, "0")}`,
          addDays(po.effective, -2),
          po.effective,
          it.category,
          dec(it.grossCents),
          dec(it.feeCents),
          dec(it.netCents ?? itemNet(it)),
          it.currency ?? "usd",
          it.description,
        ].join(","),
      );
    });
  });

  // ---- Bank statement ----
  const bank: { date: string; description: string; cents: number }[] = [];
  for (const [day, description, cents] of NOISE) bank.push({ date: `${p.period}-${String(day).padStart(2, "0")}`, description, cents });
  for (const { po, deposit } of resolved) {
    if (!deposit) continue;
    bank.push({ date: deposit.date, description: `PAYLANE PAYOUT ${po.id}`, cents: deposit.amountCents });
    if (po.depositTwice) bank.push({ date: nextBusinessDay(deposit.date), description: `PAYLANE PAYOUT ${po.id}`, cents: deposit.amountCents });
  }
  for (const pr of p.priorInTransit ?? []) bank.push({ date: pr.depositDate, description: `PAYLANE PAYOUT ${pr.id}`, cents: pr.netCents });
  for (const o of p.orphanDeposits ?? []) bank.push({ date: o.date, description: `PAYLANE PAYOUT ${o.payoutId}`, cents: o.amountCents });
  bank.sort((a, b) => a.date.localeCompare(b.date));
  const bankCsv = ["date,description,amount", ...bank.map((b) => `${b.date},${b.description},${dec(b.cents)}`)].join("\n");

  const documents: CaseDocument[] = [
    { name: `paylane-payout-reconciliation-${p.period}.csv`, kind: "payout_report", content: report.join("\n") },
    { name: `bank-statement-operating-${p.period}.csv`, kind: "bank_statement", content: bankCsv },
  ];
  if (p.priorInTransit?.length) {
    documents.push({
      name: "prior-period-in-transit.csv",
      kind: "prior_workpaper",
      content: ["payout_id,effective_date,net,status", ...p.priorInTransit.map((pr) => `${pr.id},${pr.effective},${dec(pr.netCents)},in transit at prior period end`)].join("\n"),
    });
  }

  documents.push(...(p.extraDocuments ?? []));

  // ---- Answer key ----
  let expected: Expected;
  if (p.expect) {
    expected = { decision: p.expect.decision, issue: p.expect.issue };
  } else {
    // A "post" case must be clean under the written procedure. Fail the build if it is not.
    for (const { po, net, deposit } of resolved) {
      if (periodOf(po.effective) !== p.period) throw new Error(`${p.id}: payout ${po.id} is outside the period`);
      if (deposit && deposit.amountCents !== net) throw new Error(`${p.id}: deposit for ${po.id} does not tie`);
      if (!deposit && businessDaysBetween(po.effective, end) >= 3) throw new Error(`${p.id}: ${po.id} is stale, not in transit`);
      if (po.depositTwice) throw new Error(`${p.id}: duplicate deposit in a post case`);
      for (const it of po.items) {
        if (!(p.allowedCategories ?? ["charge", "refund", "dispute"]).includes(it.category) || (it.currency ?? "usd") !== "usd" || it.netCents !== undefined) {
          throw new Error(`${p.id}: ${po.id} has a row the procedure does not allow in a post case`);
        }
      }
    }
    if (p.orphanDeposits?.length) throw new Error(`${p.id}: orphan deposit in a post case`);
    for (const pr of p.priorInTransit ?? []) if (periodOf(pr.depositDate) !== p.period) throw new Error(`${p.id}: prior payout ${pr.id} did not arrive`);

    const cash = sum(resolved.filter((r) => r.deposit).map((r) => r.net)) + sum((p.priorInTransit ?? []).map((pr) => pr.netCents));
    const inTransit = sum(resolved.filter((r) => !r.deposit).map((r) => r.net));
    const items = p.payouts.flatMap((po) => po.items);
    const fees = sum(items.map((i) => i.feeCents));
    const chargebacks = sum(items.filter((i) => i.category === "dispute" || i.category === "dispute_reversal").map((i) => -i.grossCents));
    if (chargebacks < 0 || cash < 0) throw new Error(`${p.id}: net chargebacks and cash must not be negative`);
    const lines: JournalLine[] = [
      { account: "1010", debit: cash, credit: 0 },
      { account: "6200", debit: fees, credit: 0 },
      ...(chargebacks ? [{ account: "6250", debit: chargebacks, credit: 0 }] : []),
      { account: "1250", debit: 0, credit: cash + fees + chargebacks },
    ].filter((l) => l.debit + l.credit > 0);
    expected = {
      decision: "post",
      entry: { date: end, memo: `Paylane payout reconciliation ${p.period}`, lines },
      keyFigures: { cash_deposited: cash, processing_fees: fees, in_transit_at_period_end: inTransit },
    };
  }

  return {
    id: p.id,
    workpaper: "payout",
    title: p.title,
    period: p.period,
    difficulty: p.difficulty,
    sop: p.sop ?? PAYOUT_SOP,
    chartOfAccounts: CHART,
    documents,
    keyFigureNames: PAYOUT_KEY_FIGURES,
    expected,
    validation: p.validation,
  };
}
