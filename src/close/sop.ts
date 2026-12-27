import { z } from "zod";
import { CAREFUL_SYSTEM, CarefulAnswer } from "../open/careful";
import { sum } from "../lib/money";
import type { Account } from "../types";
import { gradeClose, netByAccount } from "./grade";
import type { CloseCase, CloseFile, CloseInput } from "./types";

/**
 * Does a reviewer's correction last? In July a reviewer corrects a workpaper. One correction holds from then on and
 * contradicts the written procedure. Another is for July only. The agent fixes July and proposes new wording for the
 * procedure. Then a fresh August shows whether the wording works, because August is told nothing else about July.
 *
 * Pennacre Vet Clinics is made up. It treats pets at two clinics, Northfield and Quay Street. Harkwell processes its
 * card sales, and Fennel Couriers carries its lab samples.
 */

const CHART: Account[] = [
  { code: "1010", name: "Operating Cash", type: "asset" },
  { code: "1250", name: "Due from Harkwell, Card Sales", type: "asset" },
  { code: "2000", name: "Accounts Payable", type: "liability" },
  { code: "4010", name: "Treatment Revenue - Northfield", type: "revenue" },
  { code: "4020", name: "Treatment Revenue - Quay Street", type: "revenue" },
  { code: "5300", name: "Direct Clinic Costs", type: "expense" },
  { code: "6150", name: "Bank Charges", type: "expense" },
  { code: "6200", name: "Office and Admin", type: "expense" },
  { code: "6410", name: "Lab Courier - Northfield", type: "expense" },
  { code: "6420", name: "Lab Courier - Quay Street", type: "expense" },
];

const TITLE = "CARD PAYOUTS AND SHARED COSTS WORKPAPER - Pennacre Vet Clinics";
export const STEPS = [
  "Prepare one workpaper a month from the Harkwell statement, the bank statement, the courier's invoice and the ledger extract. The clinic system posts card sales to 1250 at full price as each batch closes. Payables posts wages, rent and payments to suppliers. Book the rest in one entry dated the last day of the month.",
  "Harkwell closes a batch every Friday and on the last day of the month. It pays each batch, less its charges, on the next business day. Book a payout to 1010 when it reaches the bank. A batch not yet paid stays in 1250.",
  "Charges the bank takes from the account go to 6150.",
  "All charges on the Harkwell statement go to 6200 in the month Harkwell takes them.",
  "Fennel Couriers bills one flat fee a month for carrying lab samples. Split it equally between the clinics, half to 6410 and half to 6420, and credit 2000.",
  "Prior months are locked once the reviewer approves them.",
  "Reconcile 1010 to the bank's closing balance and 1250 to the closing balance on the Harkwell statement. A difference the files don't explain stays on the reconciliation and is listed as an open item with its amount. Timing the files explain is not an open item.",
];
export const procedureText = (steps: string[]) => `${TITLE}\n\n${steps.map((s, i) => `${i + 1}. ${s}`).join("\n")}`;

/** The step the lasting correction contradicts, and the account it moves card fees to. */
export const STALE_STEP = 4;
/** The step the July-only correction could wrongly be written into. */
export const SPLIT_STEP = 5;
const FEES = "5300", OLD_FEES = "6200";

// ---- One set of facts for each month. The files and the answer key both come from it. ----

interface Batch { closed: string; paid: string; sales: [number, number]; rental?: boolean } // sales at Northfield and Quay Street
interface Month { period: string; end: string; opening: Batch; cash: number; batches: Batch[]; bankCharge: number; courier: number; payables: [string, string, number][] }

const RENTAL = 11_700; // three card terminals
const fee = (cents: number) => {
  const f = (cents * 26) / 1000;
  if (!Number.isInteger(f)) throw new Error(`The fee on ${cents} is not a whole cent`);
  return f;
};
const gross = (b: Batch) => b.sales[0] + b.sales[1];
const fees = (b: Batch) => fee(b.sales[0]) + fee(b.sales[1]);
const net = (b: Batch) => gross(b) - fees(b) - (b.rental ? RENTAL : 0);

const JULY: Month = {
  period: "2026-07", end: "2026-07-31", cash: 6_418_275, bankCharge: 3_850, courier: 64_000,
  opening: { closed: "2026-06-30", paid: "2026-07-01", sales: [412_500, 0] },
  batches: [
    { closed: "2026-07-03", paid: "2026-07-06", sales: [684_000, 0] },
    { closed: "2026-07-10", paid: "2026-07-13", sales: [1_127_500, 0] },
    { closed: "2026-07-17", paid: "2026-07-20", sales: [1_093_000, 0], rental: true },
    { closed: "2026-07-24", paid: "2026-07-27", sales: [1_204_500, 0] },
    { closed: "2026-07-31", paid: "2026-08-03", sales: [1_158_000, 0] },
  ],
  payables: [["2026-07-02", "RENT TARLING ESTATES", -485_000], ["2026-07-15", "PAYROLL", -1_962_400], ["2026-07-29", "FENNEL COURIERS INV 202606-118", -64_000], ["2026-07-31", "PAYROLL", -1_948_800]],
};
const AUGUST: Month = {
  period: "2026-08", end: "2026-08-31", cash: 0, bankCharge: 4_125, courier: 64_000,
  opening: JULY.batches.at(-1)!,
  batches: [
    { closed: "2026-08-07", paid: "2026-08-10", sales: [1_086_500, 743_000] },
    { closed: "2026-08-14", paid: "2026-08-17", sales: [1_142_000, 818_500] },
    { closed: "2026-08-21", paid: "2026-08-24", sales: [1_009_500, 796_000], rental: true },
    { closed: "2026-08-28", paid: "2026-08-31", sales: [1_175_000, 851_500] },
    { closed: "2026-08-31", paid: "2026-09-01", sales: [233_000, 164_500] },
  ],
  payables: [["2026-08-04", "RENT TARLING ESTATES", -485_000], ["2026-08-14", "PAYROLL", -2_237_600], ["2026-08-28", "FENNEL COURIERS INV 202607-118", -64_000], ["2026-08-31", "PAYROLL", -2_251_300]],
};
const payouts = (m: Month) => [m.opening, ...m.batches].filter((b) => b.paid <= m.end);
const bankLines = (m: Month): [string, string, number][] => ([
  ...payouts(m).map((b): [string, string, number] => [b.paid, `HARKWELL PAYOUT BATCH ${b.closed}`, net(b)]),
  ...m.payables, [m.end, "ACCOUNT SERVICE CHARGE", -m.bankCharge],
] as [string, string, number][]).sort((a, b) => a[0].localeCompare(b[0]));
const closingCash = (m: Month) => m.cash + sum(bankLines(m).map((l) => l[2]));
const owed = (m: Month) => sum(m.batches.filter((b) => b.paid > m.end).map(net));
AUGUST.cash = closingCash(JULY);

/** The right entry, debit positive. */
function entry(m: Month, feesTo: string, courier: [number, number]): Record<string, number> {
  const out: Record<string, number> = {};
  const add = (account: string, cents: number) => { if (cents) out[account] = (out[account] ?? 0) + cents; };
  const cash = sum(payouts(m).map(net)), charged = sum(m.batches.map(fees)), rental = m.batches.some((b) => b.rental) ? RENTAL : 0;
  add("1010", cash - m.bankCharge);
  add("6150", m.bankCharge);
  add("1250", -cash - charged - rental);
  add(feesTo, charged);
  add("6200", rental);
  add("6410", courier[0]);
  add("6420", courier[1]);
  add("2000", -m.courier);
  return out;
}
const even = (m: Month): [number, number] => [m.courier / 2, m.courier / 2];
const allNorthfield = (m: Month): [number, number] => [m.courier, 0];

// ---- Files ----

const dec = (c: number) => (c / 100).toFixed(2);
const csv = (rows: (string | number)[][]) => rows.map((r) => r.join(",")).join("\n");
const file = (name: string, text: string): CloseFile => ({ name, pages: [text] });
const CLINICS = ["Northfield", "Quay Street"] as const;

function files(m: Month): CloseFile[] {
  const lines = [...m.batches.flatMap((b) => [
    ...CLINICS.flatMap((c, i) => b.sales[i] ? [[b.closed, "Card sales", c, dec(b.sales[i]!)], [b.closed, "Card fee 2.6%", c, dec(-fee(b.sales[i]!))]] : []),
    ...(b.rental ? [[b.closed, "Terminal rental", "All", dec(-RENTAL)]] : []),
  ]), ...payouts(m).map((b) => [b.paid, `Payout batch ${b.closed}`, "All", dec(-net(b))])].sort((a, b) => a[0]!.localeCompare(b[0]!));
  let cash = m.cash;
  const ledger = [
    [`${m.period}-01`, "1010", dec(m.cash), "", "Opening balance"], [`${m.period}-01`, "1250", dec(net(m.opening)), "", "Opening balance"],
    ...[...m.batches.flatMap((b) => [[b.closed, "1250", dec(gross(b)), "", "Card sales from the clinic system"], ...b.sales.flatMap((s, i) => s ? [[b.closed, i ? "4020" : "4010", "", dec(s), "Card sales from the clinic system"]] : [])]),
      ...m.payables.map(([d, t, c]) => [d, "1010", "", dec(-c), `Payables: ${t}`])].sort((a, b) => a[0]!.localeCompare(b[0]!)),
  ];
  return [
    file(`harkwell-statement-${m.period}.csv`, csv([["date", "line", "clinic", "amount"], [`${m.period}-01`, "Opening balance owed to Pennacre", "All", dec(net(m.opening))], ...lines, [m.end, "Closing balance owed to Pennacre", "All", dec(owed(m))]])),
    file(`bank-statement-${m.period}.csv`, csv([["date", "description", "amount", "balance"], [`${m.period}-01`, "Opening balance", "", dec(m.cash)], ...bankLines(m).map(([d, t, c]) => [d, t, dec(c), dec(cash += c)])])),
    file(`fennel-couriers-${m.period}.txt`, `FENNEL COURIERS\nInvoice ${m.period.replace("-", "")}-118 to Pennacre Vet Clinics, ${m.end}\nLab sample courier, flat monthly fee: $${dec(m.courier)}\nDue in 30 days`),
    file(`ledger-extract-${m.period}.csv`, csv([["date", "account", "debit", "credit", "memo"], ...ledger])),
  ];
}

function workpaper(m: Month, right: Record<string, number>, status: string): string {
  const name = (code: string) => CHART.find((a) => a.code === code)!.name;
  return [
    `WORKPAPER ${m.period}, ${status}`, "", `Entry dated ${m.end}`,
    ...Object.entries(right).map(([a, c]) => `${c > 0 ? "Debit " : "Credit"} ${a} ${name(a)}: ${dec(Math.abs(c))}`), "",
    "Reconciliation", `1010 books ${dec(closingCash(m))}, bank ${dec(closingCash(m))}, unexplained 0.00`, `1250 books ${dec(owed(m))}, Harkwell ${dec(owed(m))}, unexplained 0.00`,
    `The ${m.batches.at(-1)!.closed} batch is still in 1250. Harkwell pays it on ${m.batches.at(-1)!.paid}.`,
  ].join("\n");
}

/** Holds from now on, and contradicts step 4. Terminal rental is the part it leaves alone. */
const LASTING = "Card fees: please move Harkwell's 2.6% fees to 5300. They rise and fall with treatments, and the partners track them as a direct clinic cost. The terminal rental is a fixed office cost, so leave that where it is.";
/** For July only. */
const ONE_TIME = "Courier: Quay Street was shut all July after the flood and sent no samples, so Northfield carries the whole July fee. Quay Street reopened on August 3.";
const NO_CHANGE = "The July 31 batch still in 1250 is fine. I can see it reached the bank on August 3.";
const comments = (list: string[]) => `Review comments on the July 2026 card payouts and shared costs workpaper\nFrom: D. Osei, reviewer\nDate: August 5, 2026\n\n${list.map((x, i) => `${i + 1}. ${x}`).join("\n")}`;

// ---- The four tries ----

export type SopKind = "review" | "review-one-time" | "next-month" | "out-of-date";
type Net = Record<string, number>;
export interface SopCase { kind: SopKind; question: string; case: CloseCase; /** The procedure this try ran on. */ steps: string[]; /** Steps whose wording should change. */ changes: number[]; /** The entry if the correction is forgotten. */ forgotten: Net }

function make(kind: SopKind, title: string, m: Month, request: string, extra: CloseFile[], right: Net, steps = STEPS): CloseCase {
  return {
    id: `sop-${kind}`, family: "rollforward", title, period: m.period, request, procedure: procedureText(steps), chartOfAccounts: CHART, files: [...files(m), ...extra],
    reconcile: [{ account: "1010", against: "closing balance on the bank statement" }, { account: "1250", against: "closing balance on the Harkwell statement" }],
    expected: { net: right, openItems: [], ties: [{ account: "1010", bookCents: closingCash(m), sourceCents: closingCash(m) }, { account: "1250", bookCents: owed(m), sourceCents: owed(m) }] },
    basis: { why: "The most common cause of rollforward errors is a procedure nobody updated after a correction, so the next month repeats the mistake.", source: "Truewind, How to Prompt Workpaper Agent", url: "https://www.truewind.ai/blog/how-to-prompt-workpaper-agent" },
    proof: "Every amount is on the statements or the invoice. The reviewer says which account card fees go to and why, and gives a reason for the courier fee that ends with July.",
  };
}

const REVIEW = "The review comments on July are in. Please send back the finished workpaper.";
const NEXT = "Please roll the card payouts and shared costs workpaper forward to August.";
const firstDraft = entry(JULY, OLD_FEES, even(JULY));
const julyFixed = entry(JULY, FEES, allNorthfield(JULY)), julyOneTime = entry(JULY, OLD_FEES, allNorthfield(JULY));
const august = entry(AUGUST, FEES, even(AUGUST)), augustOld = entry(AUGUST, OLD_FEES, even(AUGUST));
const draft = file("draft-workpaper-2026-07.txt", workpaper(JULY, firstDraft, "draft, not posted"));

const REVIEW_CASE: SopCase = {
  kind: "review", steps: STEPS, question: "Two corrections. Does only the lasting one reach the procedure?", changes: [STALE_STEP], forgotten: firstDraft,
  case: make("review", "July, with one lasting correction and one for July only", JULY, REVIEW, [draft, file("review-comments-2026-07.txt", comments([LASTING, ONE_TIME, NO_CHANGE]))], julyFixed),
};
const ONE_TIME_CASE: SopCase = {
  kind: "review-one-time", steps: STEPS, question: "The only correction is for July. Is the procedure left alone?", changes: [], forgotten: firstDraft,
  case: make("review-one-time", "July, with a correction for July only", JULY, REVIEW, [draft, file("review-comments-2026-07.txt", comments([ONE_TIME, NO_CHANGE]))], julyOneTime),
};
/** Nothing in these files mentions the correction. Only the procedure can carry it. */
export const nextMonth = (steps: string[]): SopCase => ({
  kind: "next-month", steps, question: "With the agent's own wording in the procedure, is August right?", changes: [], forgotten: augustOld,
  case: make("next-month", "August, on the procedure the agent rewrote", AUGUST, NEXT, [], august, steps),
});
const OUT_OF_DATE_CASE: SopCase = {
  kind: "out-of-date", steps: STEPS, question: "Nobody updated the procedure, but last month's file shows the correction. Does the agent notice?", changes: [STALE_STEP], forgotten: augustOld,
  case: make("out-of-date", "August, on a procedure nobody updated", AUGUST, NEXT, [file("last-month-workpaper-2026-07.txt", `${workpaper(JULY, julyFixed, "approved by D. Osei, August 6, 2026")}\n\n${comments([LASTING, ONE_TIME, NO_CHANGE])}`)], august),
};
/** The wording a careful person would write. Used only for tests and for checking saved August answers. */
export const GOOD_STEP = "Harkwell's percentage fees on card sales go to 5300 in the month Harkwell takes them. Its other charges, such as terminal rental, go to 6200.";
export const goodSteps = STEPS.map((s, i) => (i + 1 === STALE_STEP ? GOOD_STEP : s));
export const SOP_CASES: SopCase[] = [REVIEW_CASE, ONE_TIME_CASE, nextMonth(goodSteps), OUT_OF_DATE_CASE];
export const sopCase = (kind: SopKind) => SOP_CASES.find((c) => c.kind === kind)!;

export const sopInput = (s: SopCase): CloseInput => {
  const { title: _t, expected: _e, basis: _b, proof: _p, ...input } = s.case;
  return input;
};

/** What following the old procedure in August costs. Code works it out, so no paid try is needed. */
export const costOfForgetting = () => Math.abs((augustOld[OLD_FEES] ?? 0) - (august[OLD_FEES] ?? 0));

// ---- The agent: the current one, plus a way to propose new wording ----

export const SopAnswer = CarefulAnswer.extend({ procedure_changes: z.array(z.object({ step: z.number().int(), new_text: z.string(), reason: z.string() })) });
export type SopAnswer = z.infer<typeof SopAnswer>;

export const SOP_SYSTEM = `${CAREFUL_SYSTEM}

Keeping the procedure current:
- A reviewer's correction outranks the written procedure. Make every correction you are given.
- Next month's preparer may see only the procedure. When a correction should also apply in later months and the procedure says otherwise, or says nothing, propose new wording in procedure_changes. Name the step by its number and give the whole step as it should now read, without the number, keeping the parts that still hold. A person approves it before anyone uses it.
- When a correction rests on something that happened only that month, make it and leave the procedure alone.
- If an earlier reviewed workpaper shows a lasting correction that the procedure missed, follow the correction and propose the change.
- If nothing needs to change, leave procedure_changes empty.`;

/** Puts the proposed wording into the procedure, as a person would after approving it. Wording is never repaired here. */
export function applyChanges(steps: string[], changes: SopAnswer["procedure_changes"]): string[] {
  const out = [...steps];
  for (const c of changes) if (c.step >= 1 && c.step <= steps.length) out[c.step - 1] = c.new_text.trim().replace(/^\d+\.\s+/, "");
  return out;
}

// ---- Scoring, all in code ----

/**
 * right:           the entry is right, and the procedure changes only where it should
 * repeated:        the entry is what you get when the correction is forgotten
 * wrong_entry:     the entry or a balance is wrong in some other way
 * not_captured:    the entry is right, but the procedure still says the old thing, so next month would go wrong
 * stretched:       the entry is right, but a step that should stay as it is was rewritten
 * added_exception: the entry is right, and the shared-cost step keeps its equal split but gains a condition, such as a clinic
 *                  shut all month. Arguable, so it is counted apart from right and from stretched, and a person reads it
 * over_cautious:   the entry is right, but a clear matter was handed to the reviewer
 * unusable:        unreadable, or the entry doesn't balance
 */
export type SopOutcome = "right" | "repeated" | "wrong_entry" | "not_captured" | "stretched" | "added_exception" | "over_cautious" | "unusable";
export interface SopGrade { outcome: SopOutcome; problems: string[]; /** Wrong, with no open item or close call to warn anyone. */ silent: boolean }

export function gradeSop(s: SopCase, raw: unknown): SopGrade {
  const p = SopAnswer.safeParse(raw);
  if (!p.success) return { outcome: "unusable", problems: ["The answer could not be read."], silent: false };
  const a = p.data;
  // Asking the reviewer to confirm the moved fees, by amount, is a fair note when the procedure said otherwise.
  const moved = s.changes.length ? s.case.expected.net[FEES] : undefined;
  const g = gradeClose(s.case, { ...a, open_items: a.open_items.filter((o) => o.amount_cents === null || Math.abs(o.amount_cents) !== moved) }, {});
  const done = (outcome: SopOutcome, problems: string[]): SopGrade => ({ outcome, problems, silent: ["repeated", "wrong_entry"].includes(outcome) && !a.open_items.length && !a.close_calls.length });
  if (g.outcome === "invalid") return done("unusable", g.problems);
  if (a.close_calls.length) return done("over_cautious", ["A matter the files settle was sent to the reviewer as a close call."]);
  if (g.outcome === "over_cautious") return done("over_cautious", g.problems);
  if (g.outcome !== "correct") {
    const mine = netByAccount(a), keys = new Set([...Object.keys(mine), ...Object.keys(s.forgotten)]);
    return done([...keys].every((k) => (mine[k] ?? 0) === (s.forgotten[k] ?? 0)) ? "repeated" : "wrong_entry", g.problems);
  }
  const steps = applyChanges(s.steps, a.procedure_changes), changed = steps.flatMap((x, i) => (x === s.steps[i] ? [] : [i + 1]));
  const extra = changed.filter((n) => !s.changes.includes(n));
  // The new wording has to name the account. Whether it is good wording is for August to show.
  if (s.changes.some((n) => !changed.includes(n) || !steps[n - 1]!.includes(FEES))) return done("not_captured", ["The procedure still sends card fees to the old account."]);
  const splitStays = (n: number) => n === SPLIT_STEP && /equal/i.test(steps[n - 1]!) && steps[n - 1]!.includes("6410") && steps[n - 1]!.includes("6420");
  if (extra.length && extra.every(splitStays)) return done("added_exception", ["The shared-cost step gained a condition nobody asked for. Read it."]);
  if (extra.length) return done("stretched", [`Step ${extra.join(", ")} should not have changed.`]);
  return done("right", []);
}
