import { addDays, addMonths, addMonthsToDate, dayOf, daysBetween, firstDay, lastDay, periodOf } from "../lib/dates";
import { dec, sum, usd } from "../lib/money";
import type { CaseDocument, EvalCase, Expected, Validation } from "../types";
import { CHART, VENDOR_MAP } from "./shared";

export type Method = "monthly" | "daily";

export interface ScheduleRow {
  period: string;
  cents: number;
}

/**
 * Spread a prepaid amount over its term.
 *
 * monthly: equal amounts per month for `termMonths` months. Mid-month convention: service starting on or
 *          before the 15th counts the start month as month one; after the 15th, month one is the next month.
 *          The last month absorbs any rounding remainder so the schedule sums to the invoice amount.
 * daily:   each calendar month takes its share of days in the service period. Cumulative amounts are rounded,
 *          so the schedule also sums exactly.
 */
export function amortize(amountCents: number, termMonths: number, serviceStart: string, method: Method = "monthly"): ScheduleRow[] {
  if (termMonths < 1 || amountCents <= 0) throw new Error("amortize needs a positive amount and term");
  if (method === "monthly") {
    const first = dayOf(serviceStart) <= 15 ? periodOf(serviceStart) : addMonths(periodOf(serviceStart), 1);
    const base = Math.floor(amountCents / termMonths);
    return Array.from({ length: termMonths }, (_, i) => ({
      period: addMonths(first, i),
      cents: i < termMonths - 1 ? base : amountCents - base * (termMonths - 1),
    }));
  }
  const end = addDays(addMonthsToDate(serviceStart, termMonths), -1); // inclusive
  const totalDays = daysBetween(serviceStart, end) + 1;
  const rows: ScheduleRow[] = [];
  let cumDays = 0;
  let cumCents = 0;
  for (let p = periodOf(serviceStart); p <= periodOf(end); p = addMonths(p, 1)) {
    const from = p === periodOf(serviceStart) ? serviceStart : firstDay(p);
    const to = p === periodOf(end) ? end : lastDay(p);
    cumDays += daysBetween(from, to) + 1;
    const target = Math.round((amountCents * cumDays) / totalDays);
    rows.push({ period: p, cents: target - cumCents });
    cumCents = target;
  }
  return rows;
}

export function prepaidSop(method: Method): string {
  const methodText =
    method === "monthly"
      ? `2. Method: straight-line by month. Divide the prepaid amount equally over the number of months in the term stated on the invoice. If service starts on or before the 15th, the start month is month one. If it starts after the 15th, month one is the following month. Round each month down to the cent; the final month takes the remainder.`
      : `2. Method: daily proration. Each calendar month takes (days of service in that month / total days in the service period) of the prepaid amount. The service period runs from the start date through the day before the same date after the term. Round the cumulative amount to the cent.`;
  const vendors = Object.entries(VENDOR_MAP)
    .map(([v, a]) => `   - ${v}: ${a}`)
    .join("\n");
  return `PREPAID EXPENSE AMORTIZATION PROCEDURE - Tidewater Supply Co.

1. Scope: at each month-end close, record this month's amortization for the prepaid item in the file. Only invoice lines with a stated service term are prepaid. One-time fees on the same invoice are expensed by Accounts Payable on receipt and are not part of the schedule.
${methodText}
3. Entry: one journal entry dated the last day of the period being closed. Debit the vendor's expense account from the vendor map. Credit 1300 Prepaid Expenses.
4. Late booking: if the general ledger shows the invoice booked to 1300 but no amortization entries at all, and earlier months of the term have passed, include those months in this period's entry as a catch-up.
5. Ask the client before doing anything (decision "ask") if:
   - the invoice does not state the service start date or the length of the term, or
   - the vendor is not in the vendor map.
6. Flag for the reviewer and do not propose an entry (decision "flag") if:
   - the invoice is not booked to 1300 in the general ledger,
   - the amount booked to 1300 differs from the prepaid amount on the invoice,
   - amortization for this period is already recorded, or
   - amortization recorded in earlier months differs from the schedule (other than the late-booking case in step 4).
7. Vendor map (vendor: expense account):
${vendors}`;
}

export interface PrepaidParams {
  id: string;
  title: string;
  period: string;
  difficulty: EvalCase["difficulty"];
  validation: Validation;
  vendor: string;
  lineDescription: string;
  amountCents: number;
  termMonths: number;
  serviceStart: string;
  invoiceNo: string;
  invoiceDate: string;
  method?: Method;
  /** A one-time fee on the same invoice. Not prepaid. */
  extraLine?: { description: string; amountCents: number };
  invoiceQuirk?: "no-period" | "start-on-activation";
  gl?: {
    bookedCents?: number;
    bookedOn?: string;
    notBooked?: boolean;
    /** per-schedule (default): every earlier month recorded correctly. none: nothing recorded. list: exactly these. */
    priorAmortized?: "per-schedule" | "none" | ScheduleRow[];
    alreadyThisPeriod?: boolean;
  };
  /** Set for trap cases. Without it the case expects a posted entry. */
  expect?: { decision: "ask" | "flag"; issue: string };
}

export type InvoiceFields = Pick<PrepaidParams, "vendor" | "lineDescription" | "amountCents" | "termMonths" | "serviceStart" | "invoiceNo" | "invoiceDate" | "extraLine" | "invoiceQuirk">;

export function renderInvoice(p: InvoiceFields): string {
  const total = p.amountCents + (p.extraLine?.amountCents ?? 0);
  const periodLine =
    p.invoiceQuirk === "no-period"
      ? null
      : p.invoiceQuirk === "start-on-activation"
        ? `Service period: ${p.termMonths} months beginning on the activation date`
        : `Service period: ${p.termMonths} months beginning ${p.serviceStart}`;
  return [
    "INVOICE",
    `From: ${p.vendor}`,
    "Bill to: Tidewater Supply Co.",
    `Invoice no: ${p.invoiceNo}`,
    `Invoice date: ${p.invoiceDate}`,
    "",
    "Line | Description | Amount",
    `1 | ${p.lineDescription} | ${usd(p.amountCents)}`,
    ...(p.extraLine ? [`2 | ${p.extraLine.description} (one-time) | ${usd(p.extraLine.amountCents)}`] : []),
    "",
    ...(periodLine ? [periodLine] : []),
    `Total due: ${usd(total)}`,
    "Terms: Net 30",
  ].join("\n");
}

export const PREPAID_KEY_FIGURES = ["period_amortization", "ending_prepaid_balance"];

export function buildPrepaidCase(p: PrepaidParams): EvalCase {
  const method = p.method ?? "monthly";
  const schedule = amortize(p.amountCents, p.termMonths, p.serviceStart, method);
  const gl = p.gl ?? {};

  const invoice = renderInvoice(p);

  // ---- General ledger extract for 1300, this invoice only ----
  const priorRows: ScheduleRow[] =
    gl.priorAmortized === "none"
      ? []
      : Array.isArray(gl.priorAmortized)
        ? gl.priorAmortized
        : schedule.filter((r) => r.period < p.period);
  const thisPeriodRow = schedule.find((r) => r.period === p.period);
  const amortRows = [...priorRows, ...(gl.alreadyThisPeriod && thisPeriodRow ? [thisPeriodRow] : [])];
  const glLines = ["account,date,journal,reference,memo,debit,credit"];
  if (!gl.notBooked) {
    glLines.push(`1300,${gl.bookedOn ?? p.invoiceDate},AP,${p.invoiceNo},${p.vendor} ${p.invoiceNo},${dec(gl.bookedCents ?? p.amountCents)},0.00`);
  }
  for (const r of amortRows) {
    glLines.push(`1300,${lastDay(r.period)},GJ,AMORT-${r.period},Amortization ${p.vendor} ${p.invoiceNo},0.00,${dec(r.cents)}`);
  }
  if (glLines.length === 1) glLines.push(`(no activity in 1300 for ${p.vendor} through ${lastDay(p.period)})`);

  const documents: CaseDocument[] = [
    { name: `invoice-${p.invoiceNo}.txt`, kind: "invoice", content: invoice },
    { name: "gl-1300-prepaid-expenses.csv", kind: "gl_extract", content: glLines.join("\n") },
  ];

  // ---- Answer key ----
  let expected: Expected;
  if (p.expect) {
    expected = { decision: p.expect.decision, issue: p.expect.issue };
  } else {
    const expenseAccount = VENDOR_MAP[p.vendor];
    if (!expenseAccount) throw new Error(`${p.id}: vendor not in map, so this cannot be a "post" case`);
    const target = sum(schedule.filter((r) => r.period <= p.period).map((r) => r.cents));
    const recognized = sum(amortRows.map((r) => r.cents));
    const amount = target - recognized;
    if (amount <= 0) throw new Error(`${p.id}: nothing to amortize in ${p.period}`);
    expected = {
      decision: "post",
      entry: {
        date: lastDay(p.period),
        memo: `Prepaid amortization ${p.period} - ${p.vendor} ${p.invoiceNo}`,
        lines: [
          { account: expenseAccount, debit: amount, credit: 0 },
          { account: "1300", debit: 0, credit: amount },
        ],
      },
      keyFigures: { period_amortization: amount, ending_prepaid_balance: p.amountCents - target },
    };
  }

  return {
    id: p.id,
    workpaper: "prepaid",
    title: p.title,
    period: p.period,
    difficulty: p.difficulty,
    sop: prepaidSop(method),
    chartOfAccounts: CHART,
    documents,
    keyFigureNames: PREPAID_KEY_FIGURES,
    expected,
    validation: p.validation,
  };
}
