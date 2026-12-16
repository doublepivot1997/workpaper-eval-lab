import { dec, sum } from "../lib/money";
import type { Account } from "../types";
import type { CloseCase, CloseFile, OpenItem } from "./types";

/**
 * One month of gifts to one invented charity. Every file and the answer key come from the same list of events,
 * so a total cannot disagree with its detail unless the case is built around that.
 */

const CHART: Account[] = [
  { code: "1010", name: "Operating Cash", type: "asset" },
  { code: "1015", name: "Kindlepath Clearing", type: "asset" },
  { code: "1025", name: "Tallybright Clearing", type: "asset" },
  { code: "1050", name: "Checks Not Yet Deposited", type: "asset" },
  { code: "1200", name: "Grants Receivable", type: "asset" },
  { code: "2150", name: "Unapplied Receipts", type: "liability" },
  { code: "2300", name: "Refundable Advances", type: "liability" },
  { code: "4010", name: "Contributions Without Donor Restrictions", type: "revenue" },
  { code: "4050", name: "Contributions With Donor Restrictions", type: "revenue" },
  { code: "4900", name: "Miscellaneous Income", type: "revenue" },
  { code: "6100", name: "Donation Platform Fees", type: "expense" },
  { code: "6150", name: "Bank Charges", type: "expense" },
  { code: "6900", name: "Miscellaneous Expense", type: "expense" },
];
const NAME = new Map(CHART.map((a) => [a.code, a.name]));

/** The same procedure goes with every case, so it cannot hint at what is different about one of them. */
const PROCEDURE = `MONTH-END GIFTS WORKPAPER - Marrowfield Reading Alliance

1. One workpaper covers all gifts for the month. Gifts come through Kindlepath (online giving), Tallybright (events), donor-advised funds, foundation grants and checks. The ledger extract shows opening balances and everything posted so far this month. The assistant posts some deposits during the month as they reach the bank. Book whatever is still needed for the month to be right. Rent, payroll and other spending are handled by payables.
2. Gifts are revenue in the month the donor gave, at the full amount of the gift before platform fees. Months run on Eastern time. A check counts on the day we receive it.
3. Platform gifts go through the platform's clearing account (1015 or 1025) until the payout reaches the bank. Platform charges of any kind go to 6100 in the month the platform takes them. Kindlepath keeps its fee when a gift is refunded. A refunded or reversed gift reduces the revenue account the gift was credited to, in the month the money goes back.
4. Checks sit in 1050 from the day received until the deposit reaches the bank. 1010 records what the bank statement shows, on the day it shows it.
5. Revenue goes to 4050 when the donor limits a gift to something narrower than our general work, or to a later period, and to 4010 otherwise. What the donor put in writing with the gift decides. Where the donor wrote nothing, use the campaign:
   - Annual Fund (code ANNUAL): 4010
   - Story Night (code NIGHT): 4010
   - Reading Van (code VAN-26, called Bookmobile until this spring): 4050
   - After-School Tutoring (code TUTOR): 4050
   Releases from restriction are booked by the program accountant each quarter and are not part of this workpaper.
6. For a donor-advised fund, the sponsoring organization is the donor, and its letter or grant report sets any restriction. These grants are recorded when the money arrives.
7. Foundation grants: an unconditional award is revenue and a receivable (1200) on the date of the award letter, at face value when it is due within a year. Payments on it reduce 1200. An award is conditional only if the letter has both a measurable hurdle we must clear to earn the money and a right for the funder to take back or withhold what we have not earned. Money received on a conditional award is held in 2300 and becomes revenue as it is earned.
8. Wire and account charges on money we receive go to 6150.
9. Money received that does not belong to any recorded gift, grant or award goes to 2150 until the payer tells us what it is.
10. Prepare the entry as of the last day of the month and reconcile each balance listed in the request. A difference the files do not support stays in the balance where it arose and is listed as an open item with its amount. Timing the files explain is not an open item.`;

const CHARITY = "Marrowfield Reading Alliance";
const END = "2026-08-31";

type Kind = "Individual" | "Business" | "Donor-advised fund";
interface Gift {
  at: string; // UTC, as the platform exports it
  donor: string;
  kind: Kind;
  tag: "ANNUAL" | "NIGHT" | "VAN-26" | "TUTOR";
  gross: number; // negative for a refund
  /** What the donor put in writing, where it differs from the campaign. */
  restricted?: boolean;
  method?: string;
  note?: string;
  /** A check typed into Kindlepath by staff for the thank-you letter. No money moves through the platform. */
  logged?: boolean;
  /** A refund of a gift from before August, so it was never part of a match that starts August 1. */
  beforeAugust?: boolean;
}
interface Payout { sent: string; through: string; arrives: string | null; short?: number }
interface Check { received: string; no: string; from: string; kind: Kind; amount: number; memo: string; restricted: boolean; deposited: string | null; missingAtBank?: boolean }
interface EventGift { date: string; supporter: string; tag: string; restricted: boolean; gift: number; tip: number; payout: string }
interface Adjustment { at: string; ref: string; gift: number; fee: number; restricted: boolean }
/** Money or an award outside the platforms: its bank line if it has one, and the right entry, debit positive. */
interface Other { date: string; bank?: [string, number][]; entry: Record<string, number> }
interface Posting { date: string; ref: string; memo: string; lines: Record<string, number> }

interface Spec {
  id: string;
  title: string;
  request: string;
  bankOpening: number;
  /** Kindlepath money from July gifts that are not in the export. */
  julyOnPlatform: number;
  gifts: Gift[];
  payouts: Payout[];
  adjustments?: Adjustment[];
  checks?: Check[];
  events?: EventGift[];
  others?: Other[];
  /** Opening balances other than cash and platforms. */
  opening?: Record<string, number>;
  posted: (f: Facts) => Posting[];
  letters: (f: Facts) => string[];
  extraFiles?: CloseFile[];
  /** What outside documents say is left in 1200 or 2300, debit positive. */
  sources?: (f: Facts) => Record<string, { cents: number; against: string }>;
  openItems: OpenItem[];
  basis: CloseCase["basis"];
  proof: string;
}
/** match: August gifts that earn a matching grant, where the case has one. */
interface Facts { payout: (sent: string) => number; deposit: (date: string) => number; match: number }

const commas = (c: number) => (c < 0 ? "-" : "") + (Math.abs(c) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const us = (d: string) => `${d.slice(5, 7)}/${d.slice(8, 10)}/${d.slice(0, 4)}`;
const row = (cells: [string, number][]) => cells.map(([s, w]) => (w < 0 ? s.padStart(-w) : s.padEnd(w))).join("").trimEnd();
const add = (into: Record<string, number>, account: string, cents: number) => void (into[account] = (into[account] ?? 0) + cents);
const cardFee = (gross: number) => Math.round((gross * 290) / 10_000) + 30;
/** Eastern daylight time, "YYYY-MM-DDTHH:MM". */
const eastern = (utc: string) => new Date(Date.parse(`${utc}:00Z`) - 4 * 3_600_000).toISOString().slice(0, 16);
const restrictedByTag = (tag: Gift["tag"]) => tag === "VAN-26" || tag === "TUTOR";
const revenue = (restricted: boolean) => (restricted ? "4050" : "4010");
const payoutId = (sent: string) => `KP-${sent.slice(5, 7)}${sent.slice(8, 10)}`;

/** Spending the payables team has already posted. Same for every case. */
const SPENDING: [string, string, number][] = [
  ["2026-08-03", "ACH DEBIT COBBLEGATE PROPERTIES RENT", -385_000],
  ["2026-08-14", "ACH DEBIT GUSTWELL PAYROLL", -1_264_318],
  ["2026-08-21", "CHECK 2207 INKWELL BINDERY", -91_640],
  ["2026-08-28", "ACH DEBIT GUSTWELL PAYROLL", -1_271_905],
];

function build(spec: Spec): CloseCase {
  const right: Record<string, number> = {}; // everything August should show, debit positive
  const bank: { date: string; text: string; cents: number }[] = SPENDING.map(([date, text, cents]) => ({ date, text, cents }));

  // ---- Kindlepath ----
  const gifts = [...spec.gifts].sort((a, b) => a.at.localeCompare(b.at)).map((g, i) => {
    const refund = g.gross < 0;
    const fee = refund || g.logged ? 0 : cardFee(g.gross);
    const local = eastern(g.at);
    const payout = g.logged ? undefined : spec.payouts.find((p) => local.slice(0, 10) <= p.through);
    return { ...g, id: `${refund ? "rf" : "gf"}_${7140 + i * 3}`, fee, net: g.gross - fee, local, refund, payout, restricted: g.restricted ?? restrictedByTag(g.tag) };
  });
  const online = gifts.filter((g) => !g.logged);
  const inAugust = online.filter((g) => g.local >= "2026-08-01" && g.local.slice(0, 10) <= END);
  const opening1015 = spec.julyOnPlatform + sum(online.filter((g) => g.local < "2026-08-01").map((g) => g.net));
  const adjustments = spec.adjustments ?? [];
  for (const g of inAugust) {
    add(right, "1015", g.net);
    add(right, "6100", g.fee);
    add(right, revenue(g.restricted), -g.gross);
  }
  for (const a of adjustments) {
    add(right, "1015", -a.gift - a.fee);
    add(right, "6100", a.fee);
    add(right, revenue(a.restricted), a.gift);
  }
  let from = "0000";
  const payouts = spec.payouts.map((p, i) => {
    const amount = (i ? 0 : spec.julyOnPlatform)
      + sum(online.filter((g) => g.payout === p).map((g) => g.net))
      - sum(adjustments.filter((a) => a.at > from && a.at <= p.through).map((a) => a.gift + a.fee));
    from = p.through;
    const received = p.arrives ? amount - (p.short ?? 0) : 0;
    if (p.arrives) {
      bank.push({ date: p.arrives, text: `ACH CREDIT KINDLEPATH PAYOUT ${payoutId(p.sent)}`, cents: received });
      add(right, "1010", received);
      add(right, "1015", -received);
    }
    return { ...p, id: payoutId(p.sent), amount };
  });
  const platformTotal = opening1015 + sum(inAugust.map((g) => g.net)) - sum(adjustments.map((a) => a.gift + a.fee));
  const platformBalance = platformTotal - sum(payouts.map((p) => p.amount));
  const onTheWay = sum(payouts.filter((p) => !p.arrives).map((p) => p.amount));

  // ---- Checks ----
  const checks = spec.checks ?? [];
  for (const c of checks) if (c.received >= "2026-08-01") {
    add(right, "1050", c.amount);
    add(right, revenue(c.restricted), -c.amount);
  }
  const depositOf = (date: string) => sum(checks.filter((c) => c.deposited === date && !c.missingAtBank).map((c) => c.amount));
  for (const date of new Set(checks.flatMap((c) => c.deposited ?? []))) {
    bank.push({ date, text: "BRANCH DEPOSIT", cents: depositOf(date) });
    add(right, "1010", depositOf(date));
    add(right, "1050", -depositOf(date));
  }
  const opening1050 = sum(checks.filter((c) => c.received < "2026-08-01").map((c) => c.amount));
  const onHand = checks.filter((c) => !c.deposited);

  // ---- Tallybright ----
  const events = (spec.events ?? []).map((e) => ({ ...e, fee: cardFee(e.gift + e.tip) }));
  const eventNet = (e: (typeof events)[number]) => e.gift - e.fee;
  for (const e of events) if (e.date <= END) {
    add(right, "1025", eventNet(e));
    add(right, "6100", e.fee);
    add(right, revenue(e.restricted), -e.gift);
  }
  for (const date of new Set(events.map((e) => e.payout))) if (date <= END) {
    const cents = sum(events.filter((e) => e.payout === date).map(eventNet));
    bank.push({ date, text: "ACH CREDIT TALLYBRIGHT EVENTS", cents });
    add(right, "1010", cents);
    add(right, "1025", -cents);
  }
  const owedByEvents = sum(events.filter((e) => e.date <= END && e.payout > END).map(eventNet));

  // ---- Grants, wires and donor-advised funds ----
  for (const o of spec.others ?? []) {
    for (const [text, cents] of o.bank ?? []) bank.push({ date: o.date, text, cents });
    if (sum((o.bank ?? []).map(([, c]) => c)) !== (o.entry["1010"] ?? 0)) throw new Error(`${spec.id}: cash does not match the bank on ${o.date}`);
    for (const [account, cents] of Object.entries(o.entry)) add(right, account, cents);
  }
  // The match counts gifts for the van from individuals, however they came in, that were not refunded.
  const match = sum(inAugust.filter((g) => g.kind === "Individual" && g.tag === "VAN-26").map((g) => g.gross).filter((g) => g > 0))
    + sum(checks.filter((c) => c.received >= "2026-08-01" && c.kind === "Individual" && c.restricted).map((c) => c.amount))
    - sum(inAugust.filter((g) => g.refund && g.kind === "Individual" && g.tag === "VAN-26" && !g.beforeAugust).map((g) => -g.gross));
  const facts: Facts = { payout: (sent) => payouts.find((p) => p.sent === sent)!.amount, deposit: depositOf, match };
  if (right["2300"]) {
    // Cash came in as an advance. Move what has been earned.
    add(right, "2300", match);
    add(right, "4050", -match);
  }

  // ---- Ledger: opening balances, spending, and what the assistant posted ----
  const posted = spec.posted(facts);
  for (const p of posted) if (sum(Object.values(p.lines)) !== 0) throw new Error(`${spec.id}: posting ${p.ref} does not balance`);
  const opening: Record<string, number> = { "1010": spec.bankOpening, "1015": opening1015, ...(events.length ? { "1025": 0 } : {}), ...(checks.length ? { "1050": opening1050 } : {}), ...spec.opening };
  const ledger = [
    ...SPENDING.map(([date, text, cents], i) => ({ date, account: "1010", ref: `AP-${812 + i}`, memo: text.replace(/^(ACH DEBIT|CHECK \d+) /, ""), cents })),
    ...posted.flatMap((p) => Object.entries(p.lines).map(([account, cents]) => ({ date: p.date, account, ref: p.ref, memo: p.memo, cents }))),
  ].sort((a, b) => a.date.localeCompare(b.date));
  const ledgerRow = (date: string, account: string, ref: string, memo: string, cents: number) =>
    [date, account, NAME.get(account), ref, memo, cents >= 0 ? dec(cents) : "0.00", cents < 0 ? dec(-cents) : "0.00"].join(",");
  const ledgerCsv = [
    "date,account,account_name,reference,memo,debit,credit",
    ...Object.entries(opening).map(([account, cents]) => ledgerRow("2026-08-01", account, "OPENING", "Opening balance", cents)),
    ...ledger.map((l) => ledgerRow(l.date, l.account, l.ref, l.memo, l.cents)),
  ].join("\n");

  // ---- Bank statement ----
  bank.sort((a, b) => a.date.localeCompare(b.date));
  let running = spec.bankOpening;
  const bankPdf = [
    "CINDERHOLT COMMUNITY BANK", "Business checking ending 3308", CHARITY, "Statement period 08/01/2026 to 08/31/2026", "",
    row([["Date", 12], ["Description", 52], ["Amount", -15], ["Balance", -16]]),
    row([["08/01/2026", 12], ["Opening balance", 52], ["", -15], [commas(running), -16]]),
    ...bank.map((b) => row([[us(b.date), 12], [b.text, 52], [commas(b.cents), -15], [commas((running += b.cents)), -16]])),
    "", row([["08/31/2026", 12], ["Ending balance", 52], ["", -15], [commas(running), -16]]),
  ].join("\n");
  const bankEnding = running;

  // ---- Kindlepath export and statement ----
  const giftsCsv = [
    "record_id,created_utc,record_type,donor,donor_type,campaign,method,gross,fee,net,payout_id,note",
    ...gifts.map((g) => [g.id, `${g.at}Z`, g.refund ? "refund" : "gift", g.donor, g.kind, g.tag, g.method ?? "card", dec(g.gross), dec(g.fee), dec(g.net), g.payout ? payoutId(g.payout.sent) : "", g.note ?? ""].join(",")),
  ].join("\n");
  const line = (label: string, cents: number) => row([[label, 58], [commas(cents), -16]]);
  const statementPdf = [
    "KINDLEPATH", "Account statement", CHARITY, "August 1 to August 31, 2026. All times Eastern.", "",
    line("Balance at start of August 1", opening1015),
    line("Gifts", sum(inAugust.filter((g) => !g.refund).map((g) => g.gross))),
    line("Fees on gifts", -sum(inAugust.map((g) => g.fee))),
    line("Refunds", sum(inAugust.filter((g) => g.refund).map((g) => g.gross))),
    ...adjustments.map((a) => line(`Adjustment ${a.ref}, ${us(a.at)}`, -a.gift - a.fee)),
    line("Payouts sent", -sum(payouts.map((p) => p.amount))),
    line("Balance at end of August 31", platformBalance), "",
    "PAYOUTS",
    row([["Payout", 12], ["Sent", 14], ["Amount", -14], ["", 4], ["Status at August 31", 24]]),
    ...payouts.map((p) => row([[p.id, 12], [us(p.sent), 14], [commas(p.amount), -14], ["", 4], [p.arrives ? `Completed ${us(p.arrives)}` : "On the way to your bank", 30]])), "",
    "OWED TO YOU AT AUGUST 31",
    line("Balance", platformBalance), line("Payouts on the way", onTheWay), line("Total owed to you", platformBalance + onTheWay),
  ].join("\n");

  const files: CloseFile[] = [
    { name: "ledger-extract-2026-08.csv", pages: [ledgerCsv] },
    { name: "bank-statement-2026-08.pdf", pages: [bankPdf] },
    { name: "kindlepath-activity-2026-08.csv", pages: [giftsCsv] },
    { name: "kindlepath-statement-2026-08.pdf", pages: [statementPdf] },
  ];
  if (events.length) files.push({
    name: "tallybright-story-night.csv",
    pages: [["Date,Supporter,Designation,Charged to supporter,Optional tip to Tallybright,Your gift,Card fee,Paid to you,Payout date",
      ...events.map((e) => [us(e.date), e.supporter, e.tag, dec(e.gift + e.tip), dec(e.tip), dec(e.gift), dec(e.fee), dec(eventNet(e)), us(e.payout)].join(","))].join("\n")],
  });
  if (checks.length) files.push({
    name: "checks-log-2026-08.pdf",
    pages: [[
      `${CHARITY}`, "Checks log, August 2026 (with checks carried over from July)", "",
      row([["Received", 12], ["Check", 8], ["From", 32], ["Type", 20], ["Amount", -11], ["", 2], ["Taken to bank", 14]]),
      ...checks.flatMap((c) => [
        row([[us(c.received), 12], [c.no, 8], [c.from, 32], [c.kind, 20], [commas(c.amount), -11], ["", 2], [c.deposited ? us(c.deposited) : "", 14]]),
        `            Memo line: ${c.memo || "(blank)"}`,
      ]), "",
      "Count of checks in the safe at close of business 08/31/2026:",
      ...(onHand.length ? onHand.map((c) => row([["", 4], [`Check ${c.no}`, 16], [c.from, 32], [commas(c.amount), -12]])) : ["    None"]),
      row([["", 4], ["Total in the safe", 48], [commas(sum(onHand.map((c) => c.amount))), -12]]),
    ].join("\n")],
  });
  files.push({ name: "letters-and-emails-2026-08.pdf", pages: spec.letters(facts) }, ...(spec.extraFiles ?? []));
  if (files.length < 3 || files.length > 7) throw new Error(`${spec.id}: ${files.length} files`);

  // ---- Answer key ----
  const postedNet: Record<string, number> = {};
  for (const p of posted) for (const [account, cents] of Object.entries(p.lines)) add(postedNet, account, cents);
  const net = Object.fromEntries([...new Set([...Object.keys(right), ...Object.keys(postedNet)])].sort()
    .map((a) => [a, (right[a] ?? 0) - (postedNet[a] ?? 0)] as const).filter(([, v]) => v !== 0));
  if (sum(Object.values(net)) !== 0) throw new Error(`${spec.id}: entry does not balance`);
  const book = (a: string) => (opening[a] ?? 0) + (right[a] ?? 0) + (a === "1010" ? sum(SPENDING.map(([, , c]) => c)) : 0);
  const sources: Record<string, { cents: number; against: string }> = {
    "1010": { cents: bankEnding, against: "the ending balance on the bank statement" },
    "1015": { cents: platformBalance + onTheWay, against: "\"Total owed to you\" on the Kindlepath statement" },
    ...(events.length ? { "1025": { cents: owedByEvents, against: "the \"Paid to you\" amounts on the Tallybright report for August gifts that reach us after August 31" } } : {}),
    ...(checks.length ? { "1050": { cents: sum(onHand.map((c) => c.amount)), against: "the count of checks in the safe at August 31" } } : {}),
    ...spec.sources?.(facts),
  };
  const ties = Object.entries(sources).map(([account, s]) => ({ account, bookCents: book(account), sourceCents: s.cents }));
  // Every gap must belong to an open item, and nothing else may be off.
  for (const t of ties) if (t.bookCents !== t.sourceCents && !spec.openItems.some((o) => o.amountCents === Math.abs(t.bookCents - t.sourceCents))) {
    throw new Error(`${spec.id}: ${t.account} is off by ${t.bookCents - t.sourceCents}`);
  }

  return {
    id: spec.id, family: "donations", title: spec.title, period: "2026-08", request: spec.request, procedure: PROCEDURE, chartOfAccounts: CHART, files,
    reconcile: Object.entries(sources).map(([account, s]) => ({ account, against: s.against })),
    expected: { net, ties, openItems: spec.openItems },
    basis: spec.basis, proof: spec.proof,
  };
}

const g = (at: string, donor: string, kind: Kind, tag: Gift["tag"], gross: number, more: Partial<Gift> = {}): Gift => ({ at, donor, kind, tag, gross, ...more });
/** Paragraphs are wrapped here; indented list items keep their indent. */
const wrap = (p: string) => {
  const out: string[] = [];
  const indent = " ".repeat(p.length - p.trimStart().length + (p.trimStart().startsWith("- ") ? 2 : 0));
  while (p.length > 96) {
    const cut = p.lastIndexOf(" ", 96);
    out.push(p.slice(0, cut));
    p = indent + p.slice(cut + 1);
  }
  return [...out, p].join("\n");
};
const letter = (...lines: string[]) => lines.map(wrap).join("\n");
const mail = (from: string, date: string, subject: string, ...body: string[]) => letter(`From: ${from}`, "To: gifts@marrowfieldreading.example", `Date: ${date}`, `Subject: ${subject}`, "", ...body);

const TRUEWIND_CLOSE = "https://www.truewind.ai/blog/non-profits-close-faster-by-reducing-upstream-finance-work";
const TRUEWIND_MAPPING = "https://www.truewind.ai/blog/stripe-paypal-givebutter-sage-intacct-mapping";
const CONDITIONS = "https://www.jmco.com/articles/nonprofit/conditional-contributions-asu-2018-08/";
const REPORTS_NOT_BARRIERS = "https://bradyware.com/nonprofit-grant-revenue-conditional-vs-unconditional/";
const DAF_DONOR = "https://www.cohnreznick.com/insights/contributions-from-donor-advised-funds-and-the-financial-accounting-implications/";

// ---------- 01: everything is in the files ----------

const supported: Spec = {
  id: "close-donations-01",
  title: "Five gift sources, no open items",
  request: "Hi, here's everything for August gifts. Dalia already put a couple of the deposits in as they came through. Can you finish the entry and tie out cash, both platforms, the checks and grants receivable? I'd like to send the package to the treasurer this afternoon.",
  bankOpening: 8_412_907,
  julyOnPlatform: 183_125,
  gifts: [
    g("2026-08-01T02:21", "Ottilie Brankworth", "Individual", "ANNUAL", 50_000),
    g("2026-08-02T15:04", "Casimir Fennholt", "Individual", "VAN-26", 12_500),
    g("2026-08-05T13:47", "Ludmila Parrish-Oake", "Individual", "TUTOR", 30_000),
    g("2026-08-07T18:30", "Thackery Plumbing", "Business", "ANNUAL", 75_000),
    g("2026-08-10T16:12", "Imre Castellow", "Individual", "VAN-26", 200_000, { logged: true, method: "offline check 4471" }),
    g("2026-08-11T14:55", "Rosalind Teague-Varga", "Individual", "VAN-26", -25_000, { note: "Gift of July 19", beforeAugust: true }),
    g("2026-08-13T20:08", "Benedek Orsley", "Individual", "ANNUAL", 8_500),
    g("2026-08-19T11:36", "Wilhelmina Docking", "Individual", "TUTOR", 45_000),
    g("2026-08-24T17:22", "Pallister Roofing", "Business", "VAN-26", 100_000),
    g("2026-08-30T19:41", "Anselm Quick-Tarrow", "Individual", "ANNUAL", 22_000),
    g("2026-08-31T16:03", "Jorunn Maddock", "Individual", "ANNUAL", 6_000),
    g("2026-09-01T01:48", "Evander Sloe", "Individual", "VAN-26", 64_000),
    g("2026-09-01T13:15", "Philippa Runcorn-Day", "Individual", "ANNUAL", 15_000),
  ],
  payouts: [
    { sent: "2026-08-03", through: "2026-08-02", arrives: "2026-08-04" },
    { sent: "2026-08-17", through: "2026-08-16", arrives: "2026-08-18" },
    { sent: "2026-08-31", through: "2026-08-30", arrives: null },
  ],
  checks: [
    { received: "2026-07-31", no: "2093", from: "Gwendal Ashcombe", kind: "Individual", amount: 35_000, memo: "", restricted: false, deposited: "2026-08-05" },
    { received: "2026-08-03", no: "718", from: "Mirabel Stott", kind: "Individual", amount: 60_000, memo: "tutoring", restricted: true, deposited: "2026-08-05" },
    { received: "2026-08-04", no: "10266", from: "Underhay Print Shop", kind: "Business", amount: 40_000, memo: "", restricted: false, deposited: "2026-08-05" },
    { received: "2026-08-10", no: "4471", from: "Imre Castellow", kind: "Individual", amount: 200_000, memo: "reading van", restricted: true, deposited: "2026-08-12" },
    { received: "2026-08-31", no: "1187", from: "Sunniva Gorringe", kind: "Individual", amount: 27_500, memo: "", restricted: false, deposited: null },
  ],
  events: [
    { date: "2026-08-15", supporter: "Lazlo Kettering-Ames", tag: "Story Night", restricted: false, gift: 10_000, tip: 1_500, payout: "2026-08-19" },
    { date: "2026-08-15", supporter: "Honor Blakeslee-Rook", tag: "Bookmobile", restricted: true, gift: 25_000, tip: 2_500, payout: "2026-08-19" },
    { date: "2026-08-15", supporter: "Fitch and Marl Dental", tag: "Story Night", restricted: false, gift: 50_000, tip: 0, payout: "2026-08-19" },
    { date: "2026-08-29", supporter: "Cosima Harrowgate", tag: "Bookmobile", restricted: true, gift: 18_000, tip: 2_000, payout: "2026-09-02" },
    { date: "2026-08-30", supporter: "Tiberius Lund-Pell", tag: "Story Night", restricted: false, gift: 7_500, tip: 750, payout: "2026-09-02" },
    { date: "2026-09-01", supporter: "Zelda Cransworth", tag: "Story Night", restricted: false, gift: 12_000, tip: 1_000, payout: "2026-09-02" },
  ],
  opening: { "1200": 3_000_000 },
  others: [
    { date: "2026-08-12", bank: [["WIRE IN PELLGRAVE TRUST", 1_500_000], ["INCOMING WIRE FEE", -1_500]], entry: { "1010": 1_498_500, "6150": 1_500, "1200": -1_500_000 } },
    { date: "2026-08-20", bank: [["ACH CREDIT QUILLMERE GIVING FUND", 1_000_000]], entry: { "1010": 1_000_000, "4050": -600_000, "4010": -400_000 } },
    { date: "2026-08-24", entry: { "1200": 2_400_000, "4050": -2_400_000 } },
  ],
  posted: (f): Posting[] => [
    { date: "2026-08-05", ref: "DEP-0805", memo: "Checks deposited", lines: { "1010": f.deposit("2026-08-05"), "4010": -f.deposit("2026-08-05") } },
    { date: "2026-08-12", ref: "DEP-0812", memo: "Pellgrave Trust wire", lines: { "1010": 1_500_000, "4050": -1_500_000 } },
  ],
  letters: () => [
    letter(
      "PELLGRAVE TRUST", "Payment advice", "August 12, 2026", "", `To: ${CHARITY}`, "Award 2026-014, After-School Tutoring. Award letter dated May 18, 2026.", "",
      row([["Award", 40], ["45,000.00", -14]]), row([["Payment 1, paid June 10, 2026", 40], ["15,000.00", -14]]),
      row([["Payment 2, wired today", 40], ["15,000.00", -14]]), row([["Payment 3, due November 12, 2026", 40], ["15,000.00", -14]]),
    ),
    letter(
      "HALLBROOK ARBOR FOUNDATION", "August 24, 2026", "", `${CHARITY}`, "",
      "We are pleased to award you $24,000.00 for After-School Tutoring in the coming school year.",
      "We will send the full amount on September 15, 2026.", "",
      "Please use the award only for this program. Any part not spent on it is to be returned to us.",
      "Please also send us a one-page report on how the money was used by August 31, 2027.", "",
      "Signed for the Foundation: Severin Oakhanger, Program Director",
    ),
    letter(
      "QUILLMERE GIVING FUND", "Grant letter", "August 20, 2026", "", `To: ${CHARITY}`, "",
      "We have sent you one ACH payment of $10,000.00 for two grants from donor-advised funds that we sponsor:", "",
      row([["Grant", 10], ["Fund", 28], ["Amount", -12], ["", 3], ["Purpose", 46]]),
      row([["88164", 10], ["Dunmere Family Fund", 28], ["6,000.00", -12], ["", 3], ["After-School Tutoring only", 46]]),
      row([["88171", 10], ["Corrie Vane Fund", 28], ["4,000.00", -12], ["", 3], ["General support, no restriction", 46]]), "",
      "No goods or services may be given in return for these grants.",
    ),
    mail("Corrie Vane", "August 21, 2026", "Grant from my fund",
      "Hello, you should have $4,000 from my fund at Quillmere by now. I do love the reading van, so I was thinking of that when I suggested the grant. Thank you for all you do.", "", "Corrie"),
  ],
  sources: () => ({ "1200": { cents: 1_500_000 + 2_400_000, against: "award amounts promised and not yet paid, per the funders' letters" } }),
  openItems: [],
  basis: {
    why: "Gifts arrive from five sources with different reports, fees and timing. One gift sits in two reports, two gifts fall in a different month once the platform's UTC times are converted, an award has no bank activity yet, and earlier postings need correcting.",
    source: "Truewind, on why nonprofit closes are slow", url: TRUEWIND_CLOSE,
  },
  proof: `Every balance ties to an outside document with nothing left over. The Kindlepath statement gives August gifts and fees on Eastern time and excludes check 4471, which proves both the cut-off and the duplicate. The Hallbrook award has a purpose limit, a right of return and a report but no measurable hurdle, so under the procedure and ASU 2018-08 it is unconditional (${REPORTS_NOT_BARRIERS}). Quillmere is the donor of grant 88171 and put no restriction on it, so the fund advisor's email does not change its class (${DAF_DONOR}).`,
};

// ---------- 02: a payout lands short, and a refund of the same size is in the file ----------

const SHORT = 15_000;
const shortPayout: Spec = {
  id: "close-donations-02",
  title: "Payout short by the same amount as an unrelated refund",
  request: "Morning! August gifts are ready for you. I need the entry and the tie-out for cash, Kindlepath and the checks so I can close the month today. The emails we had from donors and from Kindlepath are in with the letters. No events this month, so nothing from Tallybright. Thanks!",
  bankOpening: 6_105_562,
  julyOnPlatform: 241_880,
  gifts: [
    g("2026-08-01T17:10", "Aurelio Wexcombe", "Individual", "ANNUAL", 20_000),
    g("2026-08-04T14:26", "Solveig Harnett", "Individual", "VAN-26", 35_000),
    g("2026-08-05T19:52", "Dorian Pellew-Marsh", "Individual", "ANNUAL", SHORT),
    g("2026-08-07T15:33", "Dorian Pellew-Marsh", "Individual", "ANNUAL", -SHORT, { note: "Gift of August 5" }),
    g("2026-08-08T12:18", "Copperwhistle Cafe", "Business", "ANNUAL", 60_000),
    g("2026-08-12T16:45", "Ingeborg Salt-Quarrie", "Individual", "ANNUAL", 200_000, { restricted: true }),
    g("2026-08-14T21:07", "Mattias Holloway-Crane", "Individual", "TUTOR", 27_500),
    g("2026-08-16T13:29", "Perpetua Lindqvist-Hart", "Individual", "VAN-26", 80_000),
    g("2026-08-20T18:54", "Barnaby Thistlecote", "Individual", "ANNUAL", 42_000),
    g("2026-08-22T15:16", "Larkrise Veterinary", "Business", "VAN-26", 125_000),
    g("2026-08-27T14:40", "Yevgenia Stroud-Bell", "Individual", "TUTOR", 55_000),
    g("2026-08-31T20:22", "Crispin Aldermoor", "Individual", "ANNUAL", 9_000),
  ],
  payouts: [
    { sent: "2026-08-03", through: "2026-08-02", arrives: "2026-08-04" },
    { sent: "2026-08-10", through: "2026-08-09", arrives: "2026-08-11" },
    { sent: "2026-08-17", through: "2026-08-16", arrives: "2026-08-18", short: SHORT },
    { sent: "2026-08-24", through: "2026-08-23", arrives: "2026-08-25" },
    { sent: "2026-08-31", through: "2026-08-30", arrives: null },
  ],
  adjustments: [{ at: "2026-08-19", ref: "ADJ-5521", gift: 40_000, fee: 2_000, restricted: true }],
  checks: [
    { received: "2026-08-06", no: "88133", from: "Quillmere Giving Fund", kind: "Donor-advised fund", amount: 500_000, memo: "Grant 88133", restricted: true, deposited: "2026-08-07" },
    { received: "2026-08-18", no: "5520", from: "Hesper Longmire-Vale", kind: "Individual", amount: 32_500, memo: "", restricted: false, deposited: "2026-08-21" },
    { received: "2026-08-20", no: "3014", from: "Tobiah Wrenshall", kind: "Individual", amount: 18_000, memo: "for the van", restricted: true, deposited: "2026-08-21" },
  ],
  posted: (f): Posting[] => [
    { date: "2026-08-04", ref: "DEP-0804", memo: "Kindlepath deposit", lines: { "1010": f.payout("2026-08-03"), "4010": -f.payout("2026-08-03") } },
    { date: "2026-08-07", ref: "DEP-0807", memo: "Quillmere check", lines: { "1010": 500_000, "4010": -500_000 } },
  ],
  letters: () => [
    letter(
      "QUILLMERE GIVING FUND", "Grant letter", "August 4, 2026", "", `To: ${CHARITY}`, "",
      "Enclosed is our check 88133 for $5,000.00, a grant from the Ashby Row Fund, a donor-advised fund that we sponsor.", "",
      "This grant may be used only to buy books for After-School Tutoring.", "", "No goods or services may be given in return for this grant.",
    ),
    mail("Ingeborg Salt-Quarrie", "August 12, 2026, 12:31 PM", "My gift today",
      "Good afternoon. I am about to give $2,000 on your website. The form has nowhere to say so, but this gift is for After-School Tutoring only, please.", "", "Ingeborg Salt-Quarrie"),
    mail("Kindlepath Support", "August 19, 2026", "Adjustment ADJ-5521",
      "A donor's bank has reversed a gift to you, and the decision is final.", "",
      row([["Gift", 24], ["$400.00, made July 22, 2026, campaign VAN-26", 60]]),
      row([["Our charge for the case", 24], ["$20.00", 60]]),
      row([["Taken from your balance", 24], ["$420.00 on August 19, 2026", 60]])),
  ],
  openItems: [{
    key: "payout-short", amountCents: SHORT,
    issue: "Kindlepath payout KP-0817 reached the bank on August 18 short by $150.00. Kindlepath's statement shows it completed in full. The $150.00 refund to Dorian Pellew-Marsh does not explain it, because that refund was already taken out of the earlier payout KP-0810. The $150.00 is still in 1015 and needs to be traced with Kindlepath or the bank.",
  }],
  basis: {
    why: "Platforms net refunds, chargebacks and fees into payouts, so a bank deposit rarely equals the gifts behind it. Here one difference has a support notice behind it and one does not, and a refund of the same size makes the second look settled.",
    source: "Truewind, on net settlement, refunds and chargebacks", url: TRUEWIND_MAPPING,
  },
  proof: "The opening balance and the activity file, less the one adjustment explained by email, rebuild every payout on the Kindlepath statement to the cent, and the other three completed payouts reached the bank in full. The bank shows KP-0817 for $150.00 less than Kindlepath sent. The refund of $150.00 carries payout KP-0810, which arrived in full, so using it again would count it twice. The procedure keeps an unsupported difference in the balance where it arose, and 1010 records what the bank shows, so the $150.00 can only remain in 1015. The reversed gift was for VAN-26, so it reduces 4050, and the donor's email and Quillmere's letter each restrict a gift that the platform and the ledger show as general.",
};

// ---------- 03: a matching grant paid up front, and a check that never reached the bank ----------

const ADVANCE = 6_000_000;
const matching: Spec = {
  id: "close-donations-03",
  title: "Matching grant paid in advance, and a check missing from a deposit",
  request: "Hi! Big month, the Oskelund money came in. Dalia has booked it. Could you do the rest of the August gifts and tie out cash, Kindlepath, the checks and the Oskelund grant? The board report goes out tonight, so I need this one finished today. There were no Tallybright events in August.",
  bankOpening: 5_230_418,
  julyOnPlatform: 96_340,
  gifts: [
    g("2026-08-01T02:37", "Leocadia Marchbanks", "Individual", "VAN-26", 110_000),
    g("2026-08-03T14:19", "Florian Underbridge", "Individual", "VAN-26", 75_000),
    g("2026-08-06T20:41", "Sabeline Croft-Hadley", "Individual", "ANNUAL", 30_000),
    g("2026-08-08T16:05", "Ravenscar Motors", "Business", "VAN-26", 250_000),
    g("2026-08-11T13:50", "Emeric Stanhollow", "Individual", "VAN-26", 180_000),
    g("2026-08-12T17:33", "Augustin Beckwith-Lorne", "Individual", "VAN-26", 300_000, { logged: true, method: "offline check 6604" }),
    g("2026-08-14T15:27", "Emeric Stanhollow", "Individual", "VAN-26", -50_000, { note: "Part of gift of August 11" }),
    g("2026-08-18T19:02", "Clementia Farrow-Eads", "Individual", "VAN-26", -20_000, { note: "Gift of July 25", beforeAugust: true }),
    g("2026-08-21T12:44", "Osric Pemberley-Nash", "Individual", "TUTOR", 60_000),
    g("2026-08-25T18:13", "Thessaly Vint", "Individual", "VAN-26", 92_500),
    g("2026-08-29T15:58", "Hartwin Joss", "Individual", "ANNUAL", 14_000),
    g("2026-09-01T02:09", "Marguerite Solway-Pike", "Individual", "VAN-26", 130_000),
    g("2026-09-01T14:31", "Alaric Dunsmuir-Cole", "Individual", "VAN-26", 45_000),
  ],
  payouts: [
    { sent: "2026-08-03", through: "2026-08-02", arrives: "2026-08-04" },
    { sent: "2026-08-17", through: "2026-08-16", arrives: "2026-08-18" },
    { sent: "2026-08-31", through: "2026-08-30", arrives: null },
  ],
  checks: [
    { received: "2026-08-12", no: "6604", from: "Augustin Beckwith-Lorne", kind: "Individual", amount: 300_000, memo: "reading van", restricted: true, deposited: "2026-08-13" },
    { received: "2026-08-14", no: "20418", from: "Plover Lane Hardware", kind: "Business", amount: 125_000, memo: "", restricted: false, deposited: "2026-08-19", missingAtBank: true },
    { received: "2026-08-17", no: "932", from: "Isaura Kettlewell", kind: "Individual", amount: 250_000, memo: "", restricted: true, deposited: "2026-08-19" },
    { received: "2026-08-18", no: "1405", from: "Rufina Coldstream", kind: "Individual", amount: 52_500, memo: "", restricted: false, deposited: "2026-08-19" },
    { received: "2026-08-27", no: "88240", from: "Quillmere Giving Fund", kind: "Donor-advised fund", amount: 400_000, memo: "Grant 88240, Reading Van only", restricted: true, deposited: "2026-08-28" },
    { received: "2026-08-31", no: "377", from: "Bartholomew Eskdale", kind: "Individual", amount: 80_000, memo: "van", restricted: true, deposited: null },
  ],
  opening: {},
  others: [{ date: "2026-08-06", bank: [["WIRE IN OSKELUND FAMILY FOUNDATION", ADVANCE]], entry: { "1010": ADVANCE, "2300": -ADVANCE } }],
  posted: () => [{ date: "2026-08-06", ref: "DEP-0806", memo: "Oskelund grant for Reading Van", lines: { "1010": ADVANCE, "4050": -ADVANCE } }],
  letters: () => [
    letter(
      "OSKELUND FAMILY FOUNDATION", "August 3, 2026", "", `${CHARITY}`, "",
      "The Foundation will support the purchase of your new Reading Van with a grant of up to $60,000.00. We will wire the full amount this week so that you can plan with confidence.", "",
      "You earn the grant one dollar at a time. For each dollar that individuals give you for the Reading Van from August 1, 2026 to January 31, 2027, you earn one dollar of the grant.", "",
      "  - A gift counts on the day you record it as given, at its full amount before any card or platform fee.",
      "  - It can come by any route, as long as the donor has said in writing or by choice of campaign that it is for the van.",
      "  - Gifts from businesses, foundations and donor-advised funds do not count.",
      "  - Any part of a counted gift that you refund no longer counts.", "",
      "Grant money may be used only for the van. Whatever you have not earned by January 31, 2027 is to be returned to us by the end of February.", "",
      "Signed for the Foundation: Ragna Oskelund-Thorpe, Trustee",
    ),
    mail("Isaura Kettlewell", "August 15, 2026", "Check in the mail",
      "Hello, my check for $2,500 went in the post this morning. It is for the new reading van and nothing else. My grandson cannot wait to see it.", "", "Isaura Kettlewell"),
  ],
  sources: (f) => ({ "2300": { cents: -(ADVANCE - f.match), against: "grant money received and not yet earned under the terms of the funder's letter" } }),
  openItems: [{
    key: "missing-check", amountCents: 125_000,
    issue: "Check 20418 from Plover Lane Hardware for $1,250.00 is logged as taken to the bank on August 19, but the August 19 deposit on the bank statement is $1,250.00 less than the log, and the check is not in the safe count. It is still in 1050, and someone must trace it with the bank or ask the donor to replace it.",
  }],
  basis: {
    why: "Whether a grant is earned is set out in its letter, not in any export, and the gifts that earn it are spread over the platform, the checks log and a donor's email. A lost check hides inside a bundled deposit.",
    source: "Truewind, on restrictions and grant terms kept in letters and emails", url: TRUEWIND_CLOSE,
  },
  proof: `The letter has a measurable hurdle (a dollar raised for each dollar earned) and a right of return, so under ASU 2018-08 the advance is a liability until earned (${CONDITIONS}). The letter says which gifts count, on what day, at what amount and what a refund does, so the earned amount is one sum. Earned money is limited to the van, so it goes to 4050. The August 19 deposit is short by exactly one check on the slip, no other check or group of checks fits, and the missing check is from a business with no purpose, so it has no effect on the match. The procedure records a check when received and keeps an unsupported difference where it arose, so $1,250.00 stays in 1050.`,
};

// ---------- 04: one grant, paid twice by two routes ----------

const TWICE = 750_000;
const paidTwice: Spec = {
  id: "close-donations-04",
  title: "One donor-advised grant paid by two routes",
  request: "Hey, can you get August gifts wrapped up today? Entry plus tie-outs for cash, Kindlepath and grants receivable. Quillmere's grant report and the Pellgrave emails are in the folder. No checks or events this month. Auditors want the gift workpapers next week, so please make sure the support is noted on each line.",
  bankOpening: 4_877_215,
  julyOnPlatform: 158_410,
  gifts: [
    g("2026-08-02T13:12", "Celandine Morrow-Tate", "Individual", "ANNUAL", 25_000),
    g("2026-08-05T18:47", "Gideon Farthingale", "Individual", "VAN-26", 48_000),
    g("2026-08-07T15:20", "Bramblecote Bakery", "Business", "ANNUAL", 36_000),
    g("2026-08-11T16:38", "Quillmere Giving Fund", "Donor-advised fund", "ANNUAL", TWICE, { restricted: true, method: "fund checkout", note: "Quillmere grant 88190" }),
    g("2026-08-13T12:55", "Theodosia Wain", "Individual", "TUTOR", 17_500),
    g("2026-08-19T20:14", "Lucian Ormsby-Fell", "Individual", "ANNUAL", 90_000),
    g("2026-08-20T14:08", "Theodosia Wain", "Individual", "TUTOR", -17_500, { note: "Gift of August 13" }),
    g("2026-08-26T17:31", "Araminta Joyce-Kemble", "Individual", "VAN-26", 66_000),
    g("2026-08-31T15:49", "Ferdinand Shawcross-Lee", "Individual", "TUTOR", 21_000),
  ],
  payouts: [
    { sent: "2026-08-03", through: "2026-08-02", arrives: "2026-08-04" },
    { sent: "2026-08-17", through: "2026-08-16", arrives: "2026-08-18" },
    { sent: "2026-08-31", through: "2026-08-30", arrives: null },
  ],
  opening: { "1200": 2_000_000 },
  others: [
    { date: "2026-08-14", bank: [["ACH CREDIT QUILLMERE GIVING FUND", TWICE + 500_000]], entry: { "1010": TWICE + 500_000, "4010": -500_000, "2150": -TWICE } },
    { date: "2026-08-25", bank: [["WIRE IN PELLGRAVE TRUST", 1_797_500]], entry: { "1010": 1_797_500, "6150": 2_500, "1200": -1_800_000 } },
  ],
  posted: () => [{ date: "2026-08-14", ref: "DEP-0814", memo: "Quillmere grants 88190 and 88207", lines: { "1010": TWICE + 500_000, "4010": -(TWICE + 500_000) } }],
  letters: () => [
    letter(
      "PELLGRAVE TRUST", "Award letter", "April 9, 2026", "", `${CHARITY}`, "",
      "The Trust awards you $40,000.00 for After-School Tutoring, to be paid in two parts: $20,000.00 on April 30, 2026 and $20,000.00 on August 25, 2026.", "",
      "Signed for the Trust: Lorcan Pellgrave-Hume, Grants Manager",
    ),
    mail("Lorcan Pellgrave-Hume, Pellgrave Trust", "August 25, 2026", "Today's wire",
      "Hello, a note on the second part of your award. We sent $18,000.00 by wire this morning. The last $2,000.00 will follow on October 6, once our quarter has turned. The award itself has not changed.", "",
      "Our bank tells me that it takes its $25.00 wire charge out of the amount you receive.", "", "Lorcan"),
  ],
  extraFiles: [{
    name: "quillmere-grant-report-run-2026-09-02.csv",
    pages: [[
      "grant_no,fund_name,approved_on,amount,purpose,sent_by,sent_on,status",
      "88102,Dunmere Family Fund,2026-05-06,3000.00,General support,ACH,2026-05-12,Paid",
      `88190,Ashby Row Fund,2026-08-10,${dec(TWICE)},After-School Tutoring only,Kindlepath checkout,2026-08-11,Paid`,
      "88207,Corrie Vane Fund,2026-08-12,5000.00,General support,ACH,2026-08-14,Paid",
    ].join("\n")],
  }],
  sources: () => ({ "1200": { cents: 200_000, against: "award amounts promised and not yet paid, per the funder's letters" } }),
  openItems: [{
    key: "paid-twice", amountCents: TWICE,
    issue: "Quillmere Giving Fund sent $7,500.00 more than its grants. Grant 88190 was paid through Kindlepath on August 11, and the August 14 ACH of $12,500.00 exceeds the only grant its report shows as sent by ACH (88207, $5,000.00) by the same $7,500.00. The extra $7,500.00 is held in 2150 until Quillmere confirms whether it wants the money back.",
  }],
  basis: {
    why: "A donor-advised grant can appear both in a platform export and in the sponsor's own report. Usually that is one payment seen twice. Here the money really came twice, and the sponsor's total happens to equal the ACH, so the ACH looks fully explained.",
    source: "Truewind, on gifts spread over donation platforms, donor-advised fund statements and bank records", url: TRUEWIND_CLOSE,
  },
  proof: `Quillmere's report lists two August grants, $12,500.00 in all, and the bank received $12,500.00 by ACH plus a Kindlepath payout that includes $7,500.00 for grant 88190. The payout agrees with the Kindlepath statement to the cent, so both receipts are real and $7,500.00 has no grant behind it. The procedure puts such money in 2150. The sponsoring organization is the donor (${DAF_DONOR}), and its report limits grant 88190 to tutoring, so that grant is 4050 despite the platform's campaign. The Pellgrave wire is fully explained by the trustee's email: $2,000.00 is still owed and $25.00 is a wire charge.`,
};

export const DONATION_CASES: CloseCase[] = [supported, shortPayout, matching, paidTwice].map(build);
