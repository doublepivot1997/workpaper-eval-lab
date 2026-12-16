/**
 * Source validation: the case generator must reproduce published worked examples before
 * any case built on the same pattern is trusted. Only the figures are used here, with citations.
 * The source wording is not reproduced.
 */
import { describe, expect, it } from "vitest";
import { buildPayoutCase, charge } from "../src/cases/payout";
import { amortize, buildPrepaidCase } from "../src/cases/prepaid";
import { CITE } from "../src/cases/shared";
import type { JournalEntry } from "../src/types";

const byAccount = (e: JournalEntry) => Object.fromEntries(e.lines.map((l) => [l.account, l.debit - l.credit]));
const v = (citation: (typeof CITE)[keyof typeof CITE]) => ({ status: "source-validated" as const, note: "", citation });

describe("OpenStax 4.2: prepaid insurance, $4,500 for six months", () => {
  it("amortizes $750 a month", () => {
    const rows = amortize(450_000, 6, "2026-01-01");
    expect(rows).toHaveLength(6);
    expect(rows.every((r) => r.cents === 75_000)).toBe(true);
  });

  it("first month entry: debit Insurance Expense 750, credit Prepaid 750, leaving 3,750", () => {
    const c = buildPrepaidCase({
      id: "v1", title: "", period: "2026-01", difficulty: "clean", validation: v(CITE.prepaidInsurance),
      vendor: "Northgate Mutual Insurance", lineDescription: "Policy, 6 months", amountCents: 450_000, termMonths: 6,
      serviceStart: "2026-01-01", invoiceNo: "V-1", invoiceDate: "2026-01-01",
    });
    expect(byAccount(c.expected.entry!)).toEqual({ "6100": 75_000, "1300": -75_000 });
    expect(c.expected.keyFigures).toEqual({ period_amortization: 75_000, ending_prepaid_balance: 375_000 });
  });
});

describe("OpenStax 4.2: prepaid rent, $8,000 for four months", () => {
  it("first month entry: debit Rent Expense 2,000, credit Prepaid 2,000, leaving 6,000", () => {
    const c = buildPrepaidCase({
      id: "v2", title: "", period: "2026-01", difficulty: "clean", validation: v(CITE.prepaidRent),
      vendor: "Calloway Properties LLC", lineDescription: "Rent, 4 months", amountCents: 800_000, termMonths: 4,
      serviceStart: "2026-01-01", invoiceNo: "V-2", invoiceDate: "2026-01-01",
    });
    expect(byAccount(c.expected.entry!)).toEqual({ "6110": 200_000, "1300": -200_000 });
    expect(c.expected.keyFigures?.ending_prepaid_balance).toBe(600_000);
  });
});

describe("OpenStax 9.1: card sales with a processor fee", () => {
  it("$300 sale at 5 percent: fee 15, cash 285", () => {
    const item = charge(30_000, "Canoe", 500, 0);
    expect(item.feeCents).toBe(1_500);
    const c = buildPayoutCase({
      id: "v3", title: "", period: "2026-03", difficulty: "clean", validation: v(CITE.cardFee),
      payouts: [{ id: "po_V3", effective: "2026-03-10", items: [item] }],
    });
    // The sales system already debited the receivable 300 and credited revenue 300.
    // Together with this entry the net effect is the published one: cash 285, card expense 15, revenue 300.
    expect(byAccount(c.expected.entry!)).toEqual({ "1010": 28_500, "6200": 1_500, "1250": -30_000 });
  });

  it("fee arithmetic matches the published exercise solutions to the cent", () => {
    expect(charge(179_000, "", 300, 0).feeCents).toBe(5_370); // 1,790 at 3 percent = 53.70
    expect(charge(112_000, "", 300, 0).feeCents).toBe(3_360); // 1,120 at 3 percent = 33.60
    expect(charge(120_000, "", 400, 0).feeCents).toBe(4_800); // 1,200 at 4 percent = 48.00
  });
});

describe("Stripe payout reconciliation docs: effective date versus bank arrival", () => {
  it("a payout effective July 31 that reaches the bank August 1 is in transit at July month-end", () => {
    const item = charge(50_000, "Order");
    const c = buildPayoutCase({
      id: "v4", title: "", period: "2025-07", difficulty: "tricky", validation: v(CITE.payoutTiming),
      payouts: [{ id: "po_V4", effective: "2025-07-31", items: [item] }],
    });
    expect(c.expected.keyFigures).toEqual({ cash_deposited: 0, processing_fees: item.feeCents, in_transit_at_period_end: 50_000 - item.feeCents });
    expect(c.documents.find((d) => d.kind === "bank_statement")!.content).not.toContain("po_V4");
  });
});
