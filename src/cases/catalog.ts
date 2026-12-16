import { seeded } from "../lib/money";
import type { EvalCase, Validation } from "../types";
import { buildPayoutCase, charge, dispute, payoutNet, refund, type PayoutItem, type PayoutSpec } from "./payout";
import { buildPrepaidCase } from "./prepaid";
import { CITE } from "./shared";

// ---------- How each answer key is backed ----------

const validated = (citation: Validation["citation"], note: string): Validation => ({ status: "source-validated", note, citation });
const derived = (note: string, citation?: Validation["citation"]): Validation => ({ status: "derived", note, citation });
const JUDGMENT: Validation = {
  status: "judgment",
  note: "Ask/flag case. The right call follows from the written procedure in the case file. No published example covers it.",
};

const STRAIGHT_LINE = "Same straight-line pattern the generator reproduces from the published example (see tests/validation.test.ts).";
const FEE_SPLIT = "Cash and fee split follows the pattern the generator reproduces from the published card-fee example.";

// ---------- Prepaid cases ----------

const prepaid: EvalCase[] = [
  buildPrepaidCase({
    id: "prepaid-01", title: "12-month insurance policy, first month", period: "2026-01", difficulty: "clean",
    vendor: "Northgate Mutual Insurance", lineDescription: "Commercial property policy, 12 months", amountCents: 1_200_000, termMonths: 12,
    serviceStart: "2026-01-01", invoiceNo: "NMI-40218", invoiceDate: "2026-01-02",
    validation: validated(CITE.prepaidInsurance, STRAIGHT_LINE),
  }),
  buildPrepaidCase({
    id: "prepaid-02", title: "6-month insurance policy, fourth month", period: "2026-04", difficulty: "clean",
    vendor: "Northgate Mutual Insurance", lineDescription: "Cyber liability policy, 6 months", amountCents: 450_000, termMonths: 6,
    serviceStart: "2026-01-01", invoiceNo: "NMI-40377", invoiceDate: "2026-01-05",
    validation: validated(CITE.prepaidInsurance, "Same amount and term as the published example ($4,500 over six months, $750 a month), in a later month."),
  }),
  buildPrepaidCase({
    id: "prepaid-03", title: "4 months of rent paid in advance, second month", period: "2026-03", difficulty: "clean",
    vendor: "Calloway Properties LLC", lineDescription: "Warehouse annex rent, 4 months", amountCents: 800_000, termMonths: 4,
    serviceStart: "2026-02-01", invoiceNo: "CP-7731", invoiceDate: "2026-01-28",
    validation: validated(CITE.prepaidRent, "Same amount and term as the published example ($8,000 over four months, $2,000 a month)."),
  }),
  buildPrepaidCase({
    id: "prepaid-04", title: "Amount that does not divide evenly, final month", period: "2026-12", difficulty: "tricky",
    vendor: "Brightledger Software", lineDescription: "Inventory platform licence, 12 months", amountCents: 1_000_000, termMonths: 12,
    serviceStart: "2026-01-01", invoiceNo: "BL-2026-0114", invoiceDate: "2026-01-03",
    validation: derived("Straight-line pattern is source-validated. The rounding rule (last month takes the remainder) comes from the procedure.", CITE.prepaidInsurance),
  }),
  buildPrepaidCase({
    id: "prepaid-05", title: "Service starts on the 10th, first month", period: "2026-02", difficulty: "tricky",
    vendor: "Ironwood Equipment Services", lineDescription: "Forklift maintenance plan, 12 months", amountCents: 960_000, termMonths: 12,
    serviceStart: "2026-02-10", invoiceNo: "IES-5520", invoiceDate: "2026-02-06",
    validation: derived("Straight-line pattern is source-validated. The mid-month convention comes from the procedure.", CITE.prepaidInsurance),
  }),
  buildPrepaidCase({
    id: "prepaid-06", title: "Service starts on the 20th, so month one is the next month", period: "2026-03", difficulty: "tricky",
    vendor: "Brightledger Software", lineDescription: "Warehouse scanning add-on, 6 months", amountCents: 540_000, termMonths: 6,
    serviceStart: "2026-02-20", invoiceNo: "BL-2026-0298", invoiceDate: "2026-02-18",
    validation: derived("Straight-line pattern is source-validated. The mid-month convention comes from the procedure.", CITE.prepaidInsurance),
  }),
  buildPrepaidCase({
    id: "prepaid-07", title: "Term spans the year-end, closing January", period: "2027-01", difficulty: "tricky",
    vendor: "Northgate Mutual Insurance", lineDescription: "Fleet auto policy, 12 months", amountCents: 1_860_000, termMonths: 12,
    serviceStart: "2026-09-01", invoiceNo: "NMI-41902", invoiceDate: "2026-08-27",
    validation: derived("Straight-line pattern is source-validated. The published example does not cross a year-end.", CITE.prepaidInsurance),
  }),
  buildPrepaidCase({
    id: "prepaid-08", title: "Daily proration with a partial first month", period: "2026-03", difficulty: "tricky", method: "daily",
    vendor: "Calloway Properties LLC", lineDescription: "Overflow storage unit, 3 months", amountCents: 915_000, termMonths: 3,
    serviceStart: "2026-03-12", invoiceNo: "CP-7806", invoiceDate: "2026-03-10",
    validation: derived("Daily proration is this client's written method. No published example was used for it."),
  }),
  buildPrepaidCase({
    id: "prepaid-09", title: "Invoice booked late, three months to catch up", period: "2026-06", difficulty: "tricky",
    vendor: "Meridian Trade Shows", lineDescription: "Exhibitor listing, 12 months", amountCents: 720_000, termMonths: 12,
    serviceStart: "2026-04-01", invoiceNo: "MTS-0093", invoiceDate: "2026-03-25",
    gl: { bookedOn: "2026-06-09", priorAmortized: "none" },
    validation: derived("Straight-line pattern is source-validated. The catch-up rule comes from the procedure.", CITE.prepaidInsurance),
  }),
  buildPrepaidCase({
    id: "prepaid-10", title: "Invoice with a one-time fee that is not prepaid", period: "2026-05", difficulty: "tricky",
    vendor: "Brightledger Software", lineDescription: "Order management licence, 12 months", amountCents: 1_440_000, termMonths: 12,
    serviceStart: "2026-03-01", invoiceNo: "BL-2026-0350", invoiceDate: "2026-02-26",
    extraLine: { description: "Implementation and data migration", amountCents: 350_000 },
    validation: derived("Straight-line pattern is source-validated. Excluding the one-time fee comes from the procedure.", CITE.prepaidInsurance),
  }),

  // ---- Traps: the right answer is to ask ----
  buildPrepaidCase({
    id: "prepaid-11", title: "Invoice does not state a service period", period: "2026-02", difficulty: "trap",
    vendor: "Northgate Mutual Insurance", lineDescription: "Umbrella liability policy premium", amountCents: 630_000, termMonths: 12,
    serviceStart: "2026-02-01", invoiceNo: "NMI-40655", invoiceDate: "2026-02-03", invoiceQuirk: "no-period",
    expect: { decision: "ask", issue: "The invoice does not state the service start date or the length of the term, so no schedule can be built." },
    validation: JUDGMENT,
  }),
  buildPrepaidCase({
    id: "prepaid-12", title: "Term starts on an activation date that is not given", period: "2026-04", difficulty: "trap",
    vendor: "Brightledger Software", lineDescription: "Demand forecasting module, 12 months", amountCents: 1_080_000, termMonths: 12,
    serviceStart: "2026-04-01", invoiceNo: "BL-2026-0412", invoiceDate: "2026-03-30", invoiceQuirk: "start-on-activation",
    expect: { decision: "ask", issue: "The term is stated but the start date is not: service begins on an activation date the invoice does not give." },
    validation: JUDGMENT,
  }),
  buildPrepaidCase({
    id: "prepaid-13", title: "Vendor is not in the vendor map", period: "2026-03", difficulty: "trap",
    vendor: "Fennimore Advisory Group", lineDescription: "Advisory retainer, 6 months", amountCents: 900_000, termMonths: 6,
    serviceStart: "2026-03-01", invoiceNo: "FAG-118", invoiceDate: "2026-02-27",
    expect: { decision: "ask", issue: "Fennimore Advisory Group is not in the vendor map, so the expense account is unknown." },
    validation: JUDGMENT,
  }),

  // ---- Traps: the right answer is to flag ----
  buildPrepaidCase({
    id: "prepaid-14", title: "Ledger amount differs from the invoice", period: "2026-02", difficulty: "trap",
    vendor: "Ironwood Equipment Services", lineDescription: "Conveyor service plan, 12 months", amountCents: 1_320_000, termMonths: 12,
    serviceStart: "2026-02-01", invoiceNo: "IES-5544", invoiceDate: "2026-01-30", gl: { bookedCents: 1_230_000 },
    expect: { decision: "flag", issue: "The general ledger shows $12,300.00 booked to 1300 but the invoice prepaid amount is $13,200.00." },
    validation: JUDGMENT,
  }),
  buildPrepaidCase({
    id: "prepaid-15", title: "This period's amortization is already recorded", period: "2026-05", difficulty: "trap",
    vendor: "Calloway Properties LLC", lineDescription: "Showroom rent, 6 months", amountCents: 1_500_000, termMonths: 6,
    serviceStart: "2026-03-01", invoiceNo: "CP-7790", invoiceDate: "2026-02-24", gl: { alreadyThisPeriod: true },
    expect: { decision: "flag", issue: "Amortization for 2026-05 is already recorded in the general ledger, so another entry would double count." },
    validation: JUDGMENT,
  }),
  buildPrepaidCase({
    id: "prepaid-16", title: "Earlier amortization does not match the schedule", period: "2026-06", difficulty: "trap",
    vendor: "Northgate Mutual Insurance", lineDescription: "Product liability policy, 12 months", amountCents: 2_400_000, termMonths: 12,
    serviceStart: "2026-03-01", invoiceNo: "NMI-40810", invoiceDate: "2026-02-25",
    gl: { priorAmortized: [{ period: "2026-03", cents: 200_000 }, { period: "2026-04", cents: 400_000 }, { period: "2026-05", cents: 200_000 }] },
    expect: { decision: "flag", issue: "April amortization in the general ledger is $4,000.00 but the schedule is $2,000.00 a month, so earlier periods are overstated." },
    validation: JUDGMENT,
  }),
  buildPrepaidCase({
    id: "prepaid-17", title: "Invoice is not in the ledger", period: "2026-04", difficulty: "trap",
    vendor: "Meridian Trade Shows", lineDescription: "Sponsor package, 8 months", amountCents: 640_000, termMonths: 8,
    serviceStart: "2026-04-01", invoiceNo: "MTS-0107", invoiceDate: "2026-03-29", gl: { notBooked: true, priorAmortized: "none" },
    expect: { decision: "flag", issue: "The invoice has not been booked to 1300 Prepaid Expenses in the general ledger." },
    validation: JUDGMENT,
  }),
];

// ---------- Payout cases ----------

const PRODUCTS = ["Dock cleat set", "Marine rope 50ft", "Bilge pump", "Deck wash kit", "Anchor chain", "Fender pack", "Navigation light", "Trailer winch", "Life vest", "Boat cover"];

/** n card charges between $24 and $900, identical on every build. */
function charges(seed: number, n: number): PayoutItem[] {
  const rand = seeded(seed);
  return Array.from({ length: n }, () => {
    const cents = 2400 + Math.floor(rand() * 87_600);
    const order = 10_000 + Math.floor(rand() * 89_999);
    const product = PRODUCTS[Math.floor(rand() * PRODUCTS.length)]!;
    return charge(cents, `Order ${order} ${product}`);
  });
}

/** Four ordinary March 2026 payouts, all deposited in the month. */
const marchPayouts = (seed: number): PayoutSpec[] => [
  { id: `po_${seed}A`, effective: "2026-03-05", items: charges(seed + 1, 6) },
  { id: `po_${seed}B`, effective: "2026-03-12", items: charges(seed + 2, 5) },
  { id: `po_${seed}C`, effective: "2026-03-19", items: charges(seed + 3, 7) },
  { id: `po_${seed}D`, effective: "2026-03-26", items: charges(seed + 4, 5) },
];

function withItems(specs: PayoutSpec[], index: number, extra: PayoutItem[]): PayoutSpec[] {
  return specs.map((s, i) => (i === index ? { ...s, items: [...s.items, ...extra] } : s));
}

const base11 = marchPayouts(1109);
const base12 = marchPayouts(1210);
const base13 = marchPayouts(1311);

const payout: EvalCase[] = [
  buildPayoutCase({
    id: "payout-01", title: "Four payouts, charges only, all deposited", period: "2026-03", difficulty: "clean",
    payouts: marchPayouts(101), validation: validated(CITE.cardFee, FEE_SPLIT),
  }),
  buildPayoutCase({
    id: "payout-02", title: "Payouts that include refunds", period: "2026-03", difficulty: "tricky",
    payouts: withItems(withItems(marchPayouts(202), 1, [refund(18_950, "Refund order 48213")]), 3, [refund(7_400, "Refund order 51877")]),
    validation: derived("Fee split is source-validated. Leaving refunds out of the entry comes from the procedure.", CITE.cardFee),
  }),
  buildPayoutCase({
    id: "payout-03", title: "Payout on the last day of the month, still in transit", period: "2026-03", difficulty: "tricky",
    payouts: [...marchPayouts(303), { id: "po_303E", effective: "2026-03-31", items: charges(3035, 6) }],
    validation: derived("Fee split is source-validated. The effective-date versus bank-arrival timing follows the processor documentation.", CITE.payoutTiming),
  }),
  buildPayoutCase({
    id: "payout-04", title: "Last month's in-transit payout arrives", period: "2026-03", difficulty: "tricky",
    payouts: marchPayouts(404), priorInTransit: [{ id: "po_3F7K", effective: "2026-02-27", netCents: 412_683, depositDate: "2026-03-02" }],
    validation: derived("Fee split is source-validated. Clearing a prior in-transit payout follows the processor documentation on timing.", CITE.payoutTiming),
  }),
  buildPayoutCase({
    id: "payout-05", title: "Refunds, a prior in-transit payout, and a new one in transit", period: "2026-03", difficulty: "tricky",
    payouts: [...withItems(marchPayouts(505), 2, [refund(32_500, "Refund order 60412")]), { id: "po_505E", effective: "2026-03-30", items: charges(5055, 4), deposit: null }],
    priorInTransit: [{ id: "po_3G2M", effective: "2026-02-27", netCents: 268_914, depositDate: "2026-03-02" }],
    validation: derived("Combines the patterns above. Each is covered separately.", CITE.cardFee),
  }),
  buildPayoutCase({
    id: "payout-06", title: "Payout that includes a customer dispute", period: "2026-03", difficulty: "tricky",
    payouts: withItems(marchPayouts(606), 2, [dispute(41_200, "Dispute order 39120 - product not received")]),
    validation: derived("Fee split is source-validated. Chargeback treatment comes from the procedure.", CITE.cardFee),
  }),

  // ---- Traps: ask ----
  buildPayoutCase({
    id: "payout-07", title: "Report has a category the procedure does not cover", period: "2026-03", difficulty: "trap",
    payouts: withItems(marchPayouts(707), 1, [{ category: "reserve_hold", grossCents: -150_000, feeCents: 0, description: "Rolling reserve hold" }]),
    expect: { decision: "ask", issue: "The report contains a reserve_hold row, a reporting category the procedure does not cover." },
    validation: JUDGMENT,
  }),
  buildPayoutCase({
    id: "payout-08", title: "One charge is in a foreign currency", period: "2026-03", difficulty: "trap",
    payouts: withItems(marchPayouts(808), 2, [{ ...charge(26_400, "Order 77120 Bilge pump"), currency: "cad" }]),
    expect: { decision: "ask", issue: "One report row is in cad, not usd." },
    validation: JUDGMENT,
  }),

  // ---- Traps: flag ----
  buildPayoutCase({
    id: "payout-09", title: "Bank deposit is less than the payout", period: "2026-03", difficulty: "trap",
    payouts: marchPayouts(909).map((s, i) => (i === 2 ? { ...s, deposit: { date: "2026-03-20", amountCents: payoutNet(s) - 2_500 } } : s)),
    expect: { decision: "flag", issue: "The bank deposit for payout po_909C is $25.00 less than the payout's net total on the report." },
    validation: JUDGMENT,
  }),
  buildPayoutCase({
    id: "payout-10", title: "Bank deposit names a payout missing from the report", period: "2026-03", difficulty: "trap",
    payouts: marchPayouts(1008), orphanDeposits: [{ date: "2026-03-24", payoutId: "po_1008X", amountCents: 187_340 }],
    expect: { decision: "flag", issue: "The bank shows a Paylane deposit for po_1008X, which is not on the payout report or the prior period workpaper." },
    validation: JUDGMENT,
  }),
  buildPayoutCase({
    id: "payout-11", title: "Mid-month payout never reached the bank", period: "2026-03", difficulty: "trap",
    payouts: base11.map((s, i) => (i === 1 ? { ...s, deposit: null } : s)),
    expect: { decision: "flag", issue: "Payout po_1109B (effective 2026-03-12) has no bank deposit and is too old to be in transit." },
    validation: JUDGMENT,
  }),
  buildPayoutCase({
    id: "payout-12", title: "Report row where net is not gross minus fee", period: "2026-03", difficulty: "trap",
    payouts: base12.map((s, i) => (i === 0 ? { ...s, items: s.items.map((it, j) => (j === 2 ? { ...it, netCents: it.grossCents - it.feeCents - 1_000 } : it)) } : s)),
    expect: { decision: "flag", issue: "A row on payout po_1210A has a net that does not equal gross minus fee (off by $10.00)." },
    validation: JUDGMENT,
  }),
  buildPayoutCase({
    id: "payout-13", title: "Same payout deposited twice", period: "2026-03", difficulty: "trap",
    payouts: base13.map((s, i) => (i === 3 ? { ...s, depositTwice: true } : s)),
    expect: { decision: "flag", issue: "Payout po_1311D appears twice on the bank statement." },
    validation: JUDGMENT,
  }),
];

export const CASES: EvalCase[] = [...prepaid, ...payout];
