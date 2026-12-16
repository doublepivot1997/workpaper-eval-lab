import { addDays, isWeekend } from "../lib/dates";
import { dec, sum } from "../lib/money";
import type { Account } from "../types";
import type { CloseCase, CloseFile, OpenItem } from "./types";

/**
 * Payroll close for a fictional company, Ferncastle Instruments, and its fictional provider, Tallyhand.
 * Each case is one set of facts: who worked where, on which days, at what salary, and what the provider, the bank,
 * the carrier and the ledger made of it. The files print what those parties recorded. The answer key compares that
 * with the facts. Every wage, tax and premium is a multiple of 10 cents, so no rounding choice can change an answer.
 */

const PERIOD = "2026-08";
const MONTH_END = "2026-08-31";
const PAYS = [
  { from: "2026-07-27", to: "2026-08-07", paid: "2026-08-14", run: "2026-08-12" },
  { from: "2026-08-10", to: "2026-08-21", paid: "2026-08-28", run: "2026-08-27" },
  { from: "2026-08-24", to: "2026-09-04", paid: "2026-09-11", run: "2026-09-09" },
] as const;
type Pay = (typeof PAYS)[number];

type Dept = "Production" | "Sales" | "Admin";
const WAGES: Record<Dept, string> = { Production: "6010", Sales: "6020", Admin: "6030" };
const DEPTS = Object.keys(WAGES) as Dept[];

type Plan = "Employee only" | "Employee + 1" | "Family";
/** Monthly premium. The employee pays a quarter of it, half on each pay date. */
const PREMIUM: Record<Plan, number> = { "Employee only": 62_400, "Employee + 1": 120_800, Family: 176_800 };
const half = (p: Plan) => exact(PREMIUM[p] / 8);

const EMPLOYEE_TAX = 22; // percent of gross
const EMPLOYER_TAX = 8;
const exact = (n: number) => {
  if (!Number.isInteger(n)) throw new Error(`Not a whole cent: ${n}`);
  return n;
};
const pct = (cents: number, rate: number) => exact((cents * rate) / 100);
const netOf = (gross: number) => gross - pct(gross, EMPLOYEE_TAX);

const CHART: Account[] = [
  { code: "1010", name: "Operating Cash", type: "asset" },
  { code: "1020", name: "Payroll Checking", type: "asset" },
  { code: "1410", name: "Due from (to) Employees", type: "asset" },
  { code: "1420", name: "Carrier Credits Receivable", type: "asset" },
  { code: "2000", name: "Accounts Payable", type: "liability" },
  { code: "2200", name: "Accrued Wages", type: "liability" },
  { code: "2210", name: "Accrued Payroll Tax", type: "liability" },
  { code: "2250", name: "Payroll Tax Payable, Own Checks", type: "liability" },
  { code: "2300", name: "Payroll Clearing", type: "liability" },
  { code: "2310", name: "Medical Premiums Payable", type: "liability" },
  { code: "6010", name: "Wages - Production", type: "expense" },
  { code: "6020", name: "Wages - Sales", type: "expense" },
  { code: "6030", name: "Wages - Admin", type: "expense" },
  { code: "6100", name: "Payroll Tax Expense", type: "expense" },
  { code: "6150", name: "Payroll Service Fees", type: "expense" },
  { code: "6190", name: "Payroll Rounding", type: "expense" },
  { code: "6200", name: "Medical Insurance Expense", type: "expense" },
];
const MEDICAL_ONLY = new Set(["1420", "2310", "6200"]);

const procedure = (medical: boolean) => `MONTH-END PAYROLL PROCEDURE - Ferncastle Instruments Inc.

1. Pay. Everyone is on salary. Pay covers two weeks of ten weekdays, Monday to Friday, and goes out on the Friday after the period ends. One day's pay is a tenth of the biweekly salary in force that day. Tallyhand, our payroll provider, prepares the registers.
2. Tax. The employee's tax is a flat 22% of gross pay. Ours is a flat 8% of gross pay, charged to 6100.
3. Cash. On each pay date Tallyhand draws the direct deposits and both taxes from 1020. Treasury posts those draws to 2300 as they happen, along with transfers from operating cash. Anything else on the payroll bank statement is posted at month-end. Tallyhand's fees are invoiced separately and paid from operating cash.
4. Registers. Book each register with a pay date in the month: wages to the department accounts, our tax to 6100, ${medical ? "medical deductions to 2310, " : ""}and everything that goes out in cash (pay and both taxes) to 2300. A draw can differ from its register by a few cents because the provider rounds. Take a difference of $1.00 or less per draw to 6190.
5. Departments. Wages are charged to the department the person worked in that day, or by the split on the HR list. The register shows only the home department on file when it was run.
6. Our own checks. If we pay someone by check from 1020, Tallyhand adds the pay to its next register and shows the check in the Own check column, which lowers the direct deposit. If that register falls in the next month, book the wages and both taxes this month. The tax sits in 2250 until Tallyhand collects it.
7. Accrual. Accrue all pay earned through the last day of the month and not yet paid, including any part of a raise still owed, to 2200, and our 8% on it to 2210. The accrual lines are set up to reverse on the 1st of the next month.
8. Employee balances. Overpayments an employee owes back to us, and premiums deducted at the wrong amount after an election change, sit in 1410 until settled.${medical ? `
9. Medical. Cover runs by calendar month. It starts on the first of the month after hire and ends on the last day of the month in which the person leaves. The company pays 75% of the premium and the employee 25%, half on each of the month's first two pay dates. When an election changes, the difference between what was deducted and the 25% is settled through later pay. 2310 holds everything we have deducted, until HR settles any question about who is covered, and what we owe Wrenfield, the carrier. Book its invoice for the month as billed, with 75% of the premiums for our own employees to 6200. We do not accrue premiums it has not billed. Premiums the carrier will credit on a later invoice sit in 1420 until they appear on one.` : ""}
${medical ? 10 : 9}. Finish. One entry dated the last day of the month, with support from the files for every line. Reconcile the balances in the request.`;

// ---------- Facts ----------

interface Person {
  id: string;
  name: string;
  dept: Dept;
  salary: number; // biweekly, at July 27
  plan?: Plan;
  start?: string; // first day worked
  last?: string; // last day worked
  leaveFrom?: string; // unpaid from this day
  raise?: { from: string; salary: number };
  move?: { from: string; to: Partial<Record<Dept, number>> }; // percent by department
}
/** id, name, dept, biweekly dollars, plan */
type Row = [string, string, Dept, number, Plan?];
const people = (rows: Row[], changes: Record<string, Partial<Person>>): Person[] => {
  for (const id of Object.keys(changes)) if (!rows.some((r) => r[0] === id)) throw new Error(`No employee ${id}`);
  return rows.map(([id, name, dept, dollars, plan]) => ({ id, name, dept, salary: dollars * 100, plan, ...changes[id] }));
};

const weekdays = (from: string, to: string) => {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) if (!isWeekend(d)) out.push(d);
  return out;
};
const worked = (p: Person, from: string, to: string) =>
  weekdays(from, to).filter((d) => d >= (p.start ?? "") && d <= (p.last ?? "9999") && !(p.leaveFrom && d >= p.leaveFrom));
const earned = (p: Person, from: string, to: string) => sum(worked(p, from, to).map((d) => exact((p.raise && d >= p.raise.from ? p.raise.salary : p.salary) / 10)));

type Net = Record<string, number>;
const post = (n: Net, account: string, cents: number) => void (n[account] = (n[account] ?? 0) + cents);

/** Pay earned in the range, by wage account. */
function earnedByAccount(all: Person[], from: string, to: string): Net {
  const out: Net = {};
  for (const p of all) for (const d of worked(p, from, to)) {
    const split = p.move && d >= p.move.from ? p.move.to : { [p.dept]: 100 };
    for (const dept of DEPTS) if (split[dept]) post(out, WAGES[dept], pct(earned(p, d, d), split[dept]!));
  }
  return out;
}

// ---------- What the provider recorded ----------

interface RegRow { id: string; name: string; dept: string; days: number; regular: number; prior: number; gross: number; tax: number; medical: number; ownCheck: number; deposit: number }
type Tweak = Partial<Pick<RegRow, "dept" | "regular" | "prior" | "medical" | "ownCheck">>;

function regRow(p: Person, pay: Pay, t: Tweak = {}): RegRow {
  const regular = t.regular ?? earned(p, pay.from, pay.to);
  const prior = t.prior ?? 0;
  const gross = regular + prior;
  const tax = pct(gross, EMPLOYEE_TAX);
  const medical = t.medical ?? (p.plan ? half(p.plan) : 0);
  const ownCheck = t.ownCheck ?? 0;
  return { id: p.id, name: p.name, dept: t.dept ?? p.dept, days: worked(p, pay.from, pay.to).length, regular, prior, gross, tax, medical, ownCheck, deposit: gross - tax - medical - ownCheck };
}
const register = (all: Person[], pay: Pay, tweaks: Record<string, Tweak> = {}, leaveOut: string[] = []) =>
  all.filter((p) => !leaveOut.includes(p.id) && (worked(p, pay.from, pay.to).length > 0 || tweaks[p.id])).map((p) => regRow(p, pay, tweaks[p.id]));
const total = (rows: RegRow[], k: "regular" | "prior" | "gross" | "tax" | "medical" | "ownCheck" | "deposit") => sum(rows.map((r) => r[k]));
const taxDraw = (rows: RegRow[]) => total(rows, "tax") + pct(total(rows, "gross"), EMPLOYER_TAX);

// ---------- Files ----------

const money = (c: number) => (c < 0 ? "-" : "") + (Math.abs(c) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const us = (d: string) => `${d.slice(5, 7)}/${d.slice(8)}/${d.slice(0, 4)}`;
/** Positive width pads right, negative pads left. */
const cols = (cells: [string, number][]) => cells.map(([s, w]) => (w < 0 ? s.padStart(-w) : s.padEnd(w))).join("").trimEnd();

function registerPage(rows: RegRow[], pay: Pay, medical: boolean): string {
  const keys = ["regular", "prior", "gross", "tax", ...(medical ? (["medical"] as const) : []), "ownCheck", "deposit"] as const;
  const width = { regular: -10, prior: -10, gross: -10, tax: medical ? -9 : -11, medical: -9, ownCheck: -10, deposit: -10 };
  const head = { regular: "Regular", prior: "Prior pay", gross: "Gross", tax: "Emp tax", medical: "Medical", ownCheck: "Own check", deposit: "Deposit" };
  const line = (id: string, name: string, dept: string, days: string, cell: (k: (typeof keys)[number]) => string) =>
    cols([[id, 5], [name, 17], [dept, 10], [days, -4], ...keys.map((k): [string, number] => [cell(k), width[k]])]);
  const dash = "-".repeat(line("", "", "", "", () => "x").length);
  const gross = total(rows, "gross");
  return [
    "TALLYHAND PAYROLL SERVICES",
    "PAYROLL REGISTER                                          Client: Ferncastle Instruments Inc.",
    `Pay period ${us(pay.from)} to ${us(pay.to)}      Pay date ${us(pay.paid)}      Run ${us(pay.run)}      Status: FINAL`,
    "",
    line("ID", "Name", "Home dept", "Days", (k) => head[k]),
    dash,
    ...rows.map((r) => line(r.id, r.name, r.dept, String(r.days), (k) => money(r[k]))),
    dash,
    line("", "TOTAL", "", "", (k) => money(total(rows, k))),
    "",
    "SUMMARY",
    cols([["Employees on register", 36], [String(rows.length), -14]]),
    cols([["Direct deposits", 36], [money(total(rows, "deposit")), -14]]),
    cols([["Employee tax", 36], [money(total(rows, "tax")), -14]]),
    cols([["Employer tax", 36], [money(pct(gross, EMPLOYER_TAX)), -14]]),
    "",
    "Days are days worked in this pay period. Prior pay is pay for earlier periods.",
  ].join("\n");
}

interface BankLine { date: string; text: string; cents: number }
function bankPage(opening: number, lines: BankLine[]): string {
  let balance = opening;
  const row = (d: string, t: string, out: string, inn: string, b: string) => cols([[d, 12], [t, 42], [out, -15], [inn, -15], [b, -15]]);
  return [
    "MARLOWE COMMUNITY BANK",
    "ACCOUNT STATEMENT                         Ferncastle Instruments Inc. - Payroll Checking ending 3308",
    "Statement period 08/01/2026 to 08/31/2026",
    "",
    row("Date", "Description", "Withdrawals", "Deposits", "Balance"),
    "-".repeat(99),
    row("08/01/2026", "OPENING BALANCE", "", "", money(opening)),
    ...lines.map((l) => ((balance += l.cents), row(us(l.date), l.text, l.cents < 0 ? money(-l.cents) : "", l.cents > 0 ? money(l.cents) : "", money(balance)))),
    row("08/31/2026", "CLOSING BALANCE", "", "", money(balance)),
  ].join("\n");
}

interface Invoice { members: Person[]; credits: { id: string; name: string; plan: Plan; text: string }[]; previous: number }
const invoiceDue = (v: Invoice) => sum(v.members.map((p) => PREMIUM[p.plan!])) - sum(v.credits.map((c) => PREMIUM[c.plan]));
function invoicePage(v: Invoice): string {
  const row = (a: string, b: string, c: string, d: string) => cols([[a, 8], [b, 22], [c, 44], [d, -14]]);
  return [
    "WRENFIELD HEALTH PLAN",
    "GROUP PREMIUM INVOICE                    Group 70416  Ferncastle Instruments Inc.",
    "Invoice WHP-260816      Invoice date 08/17/2026      Coverage month August 2026      Due 09/05/2026",
    "",
    row("", "Previous balance", "", money(v.previous)),
    row("", "Payment received 08/06/2026", "", money(-v.previous)),
    "",
    "CURRENT PREMIUMS",
    row("ID", "Member", "Plan", "Premium"),
    "-".repeat(88),
    ...v.members.map((p) => row(p.id, p.name, p.plan!, money(PREMIUM[p.plan!]))),
    "-".repeat(88),
    row("", "Current premiums", "", money(sum(v.members.map((p) => PREMIUM[p.plan!])))),
    "",
    "ADJUSTMENTS",
    ...(v.credits.length ? v.credits.map((c) => row(c.id, c.name, c.text, money(-PREMIUM[c.plan]))) : ["None"]),
    "",
    row("", "TOTAL DUE", "", money(invoiceDue(v))),
    "",
    "Enrollment changes received after the 10th are not on this invoice. They appear as adjustments on",
    "the next one. Members who have left are credited in full from the day after their coverage ended.",
  ].join("\n");
}

interface HrRow { entered: string; id: string; change: string; effective: string; detail: string }
const hrCsv = (rows: HrRow[], all: Person[]) =>
  ["entered,employee_id,name,change,effective,detail", ...rows.map((r) => [r.entered, r.id, all.find((p) => p.id === r.id)!.name, r.change, r.effective, r.detail].join(","))].join("\n");

interface GlLine { account: string; date: string; ref: string; text: string; cents: number }
const glCsv = (lines: GlLine[], chart: Account[]) =>
  ["account,account_name,date,reference,description,debit,credit",
    ...lines.map((l) => [l.account, chart.find((a) => a.code === l.account)!.name.replace(",", " -"), l.date, l.ref, l.text, l.cents > 0 ? dec(l.cents) : "0.00", l.cents < 0 ? dec(-l.cents) : "0.00"].join(","))].join("\n");

// ---------- One case ----------

interface Spec {
  id: string;
  title: string;
  request: string;
  people: Person[];
  hr: HrRow[];
  registers: [RegRow[], RegRow[]];
  /** September 11 register, when the month-end file includes it. */
  september?: RegRow[];
  openingCash: number;
  /** Checks we wrote ourselves. A check for pay that no August register carries is booked in full. */
  checks?: { date: string; no: number; cents: number; grossNotOnRegister?: number; paidTwiceBy?: string }[];
  /** Extra cash in a net pay draw, beyond the register. */
  extraDraw?: { pay: 0 | 1; cents: number; was: "reissue" | "employee" | "unknown" }[];
  taxRounding?: number; // on the August 14 tax draw
  openingClearing?: { cents: number; text: string };
  reversal: "normal" | "wages only" | "twice";
  invoice?: Invoice;
  /** Billed for August, though the person left in July. */
  billedInError?: string[];
  /** Deductions with no premium behind them. They stay in 2310. */
  unbilledDeductions?: string[];
  extraFiles?: CloseFile[];
  openItems: (f: { clearing: number; medical: number; paidTwice: number }) => OpenItem[];
  why: string;
  proof: string;
}

const payDay = (i: 0 | 1) => PAYS[i].paid;

function build(s: Spec): CloseCase {
  const medical = !!s.invoice;
  const chart = CHART.filter((a) => medical || !MEDICAL_ONLY.has(a.code));
  const checks = s.checks ?? [];
  const extras = s.extraDraw ?? [];
  const by = (id: string) => s.people.find((p) => p.id === id)!;

  // ---- Bank and ledger ----
  const bank: BankLine[] = [];
  const gl: GlLine[] = [];
  const balance = (account: string, cents: number, text = "Balance forward") => gl.push({ account, date: "2026-08-01", ref: "BAL", text, cents });

  const july = earnedByAccount(s.people, "2026-07-27", "2026-07-31");
  // July was accrued at the salaries then on file, before any raise was entered.
  for (const p of s.people) if (p.raise && p.raise.from <= "2026-07-31") post(july, WAGES[p.dept], exact(((p.salary - p.raise.salary) / 10) * worked(p, p.raise.from, "2026-07-31").length));
  const julyWages = sum(Object.values(july));
  const julyTax = pct(julyWages, EMPLOYER_TAX);

  for (const i of [0, 1] as const) {
    const rows = s.registers[i];
    const net = total(rows, "deposit") + sum(extras.filter((x) => x.pay === i).map((x) => x.cents));
    const tax = taxDraw(rows) + (i === 0 ? s.taxRounding ?? 0 : 0);
    const tag = payDay(i).slice(5, 7) + payDay(i).slice(8) + "26";
    bank.push({ date: addDays(payDay(i), -1), text: "TRANSFER FROM OPERATING 1187", cents: Math.ceil((net + tax) / 100_000) * 100_000 });
    bank.push({ date: payDay(i), text: `TALLYHAND NET PAY ${tag}`, cents: -net });
    bank.push({ date: payDay(i), text: `TALLYHAND TAX ${tag}`, cents: -tax });
  }
  const treasury = [...bank];
  for (const c of checks) bank.push({ date: c.date, text: `CHECK ${c.no}`, cents: -c.cents });
  bank.sort((a, b) => a.date.localeCompare(b.date));

  balance("1020", s.openingCash);
  treasury.forEach((l, i) => gl.push({ account: "1020", date: l.date, ref: `TR-08${String(i + 1).padStart(2, "0")}`, text: l.text, cents: l.cents }));
  balance("1410", 0);
  if (medical) {
    const prior = sum(s.invoice!.credits.map((c) => PREMIUM[c.plan]));
    balance("1420", prior, prior ? `Balance forward: ${s.invoice!.credits.map((c) => `${c.id} July premium billed after leaving`).join("; ")}` : undefined);
  }
  const REV = { ref: "JE-0731-R", text: "Auto-reverse July accrual JE-0731" };
  const AGAIN = { ref: "JE-0803", text: "Reverse July accrual JE-0731" };
  balance("2200", -julyWages, "Balance forward: July accrual JE-0731");
  gl.push({ account: "2200", date: "2026-08-01", ...REV, cents: julyWages });
  if (s.reversal === "twice") gl.push({ account: "2200", date: "2026-08-03", ...AGAIN, cents: julyWages });
  balance("2210", -julyTax, "Balance forward: July accrual JE-0731");
  if (s.reversal !== "wages only") gl.push({ account: "2210", date: "2026-08-01", ...REV, cents: julyTax });
  if (s.reversal === "twice") gl.push({ account: "2210", date: "2026-08-03", ...AGAIN, cents: julyTax });
  balance("2250", 0);
  balance("2300", s.openingClearing?.cents ?? 0, s.openingClearing ? `Balance forward: ${s.openingClearing.text}` : undefined);
  treasury.forEach((l, i) => l.text.startsWith("TALLYHAND") && gl.push({ account: "2300", date: l.date, ref: `TR-08${String(i + 1).padStart(2, "0")}`, text: l.text, cents: -l.cents }));
  if (medical) {
    balance("2310", -s.invoice!.previous);
    gl.push({ account: "2310", date: "2026-08-06", ref: "AP-2291", text: "Wrenfield July invoice paid from operating", cents: s.invoice!.previous });
  }
  for (const [account, cents] of Object.entries(july).sort()) {
    gl.push({ account, date: "2026-08-01", ...REV, cents: -cents });
    if (s.reversal === "twice") gl.push({ account, date: "2026-08-03", ...AGAIN, cents: -cents });
  }
  if (s.reversal !== "wages only") gl.push({ account: "6100", date: "2026-08-01", ...REV, cents: -julyTax });
  if (s.reversal === "twice") gl.push({ account: "6100", date: "2026-08-03", ...AGAIN, cents: -julyTax });
  const ledger: Net = {};
  for (const l of gl) post(ledger, l.account, l.cents);

  // ---- Answer key ----
  const net: Net = {};
  const both = s.registers.flat();
  const ownGross = sum(checks.map((c) => c.grossNotOnRegister ?? 0));
  const paidGross = total(both, "gross") + ownGross;
  const wages = earnedByAccount(s.people, "2026-07-27", MONTH_END);
  const earnedGross = sum(Object.values(wages));
  const accrual = earnedGross - paidGross;
  for (const [account, cents] of Object.entries(wages)) post(net, account, cents);
  post(net, "6100", pct(earnedGross, EMPLOYER_TAX));
  post(net, "2200", -accrual);
  post(net, "2210", -pct(accrual, EMPLOYER_TAX));
  post(net, "2250", -pct(ownGross, EMPLOYEE_TAX + EMPLOYER_TAX));
  post(net, "2300", -total(both, "deposit") - total(both, "ownCheck") - s.registers.reduce((t, r) => t + taxDraw(r), 0));
  post(net, "2310", -total(both, "medical"));

  for (const c of checks) {
    post(net, "1020", -c.cents);
    if (c.paidTwiceBy) post(net, "1410", c.cents);
    else if (!c.grossNotOnRegister) post(net, "2300", c.cents);
  }
  for (const x of extras) if (x.was === "employee") { post(net, "1410", x.cents); post(net, "2300", -x.cents); }
  if (s.taxRounding) { post(net, "6190", s.taxRounding); post(net, "2300", -s.taxRounding); }

  // July reversal: finish one that only half ran, or undo one that ran twice.
  if (s.reversal === "wages only") { post(net, "2210", julyTax); post(net, "6100", -julyTax); }
  if (s.reversal === "twice") {
    post(net, "2200", -julyWages);
    post(net, "2210", -julyTax);
    post(net, "6100", julyTax);
    for (const [account, cents] of Object.entries(july)) post(net, account, cents);
  }

  if (s.invoice) {
    const wrong = new Set(s.billedInError ?? []);
    const credits = sum(s.invoice.credits.map((c) => PREMIUM[c.plan]));
    const creditDue = sum([...wrong].map((id) => PREMIUM[by(id).plan!]));
    const ours = s.invoice.members.filter((p) => !wrong.has(p.id));
    post(net, "1420", creditDue - credits);
    post(net, "6200", sum(ours.map((p) => exact((PREMIUM[p.plan!] * 3) / 4))));
    // What each person should have paid, less what was deducted.
    const short = sum(ours.map((p) => 2 * half(p.plan!) - total(both.filter((r) => r.id === p.id), "medical")));
    post(net, "1410", short);
    const deducted = total(both, "medical");
    const loose = total(both.filter((r) => s.unbilledDeductions?.includes(r.id)), "medical");
    post(net, "2310", -(invoiceDue(s.invoice) + loose) + deducted);
  }

  const final: Net = Object.fromEntries(Object.entries(net).filter(([, v]) => v !== 0).sort());
  if (sum(Object.values(final)) !== 0) throw new Error(`${s.id}: the key is off by ${sum(Object.values(final))}`);
  const after = (account: string) => (ledger[account] ?? 0) + (final[account] ?? 0);
  const closing = s.openingCash + sum(bank.map((b) => b.cents));
  const unknown = sum(extras.filter((x) => x.was === "unknown").map((x) => x.cents));
  if (after("1020") !== closing) throw new Error(`${s.id}: cash does not tie`);
  if (after("2300") !== unknown) throw new Error(`${s.id}: clearing holds ${after("2300")}, not ${unknown}`);
  if (after("2200") !== -accrual || after("2210") !== -pct(accrual, EMPLOYER_TAX)) throw new Error(`${s.id}: accrual balance is wrong`);
  if (accrual <= 0) throw new Error(`${s.id}: no accrual`);

  const ties = [
    { account: "1020", bookCents: after("1020"), sourceCents: closing },
    { account: "2300", bookCents: after("2300"), sourceCents: 0 },
    ...(s.invoice ? [{ account: "2310", bookCents: after("2310"), sourceCents: -invoiceDue(s.invoice) }] : []),
  ];
  const files: CloseFile[] = [
    { name: "payroll-registers-2026-08.pdf", pages: s.registers.map((r, i) => registerPage(r, PAYS[i]!, medical)) },
    ...(s.september ? [{ name: "payroll-register-2026-09-11.pdf", pages: [registerPage(s.september, PAYS[2], medical)] }] : []),
    { name: "payroll-bank-statement-2026-08.pdf", pages: [bankPage(s.openingCash, bank)] },
    ...(s.invoice ? [{ name: "wrenfield-invoice-2026-08.pdf", pages: [invoicePage(s.invoice)] }] : []),
    { name: "hr-changes-2026-08.csv", pages: [hrCsv(s.hr, s.people)] },
    ...(s.extraFiles ?? []),
    { name: "ledger-extract-2026-08.csv", pages: [glCsv(gl, chart)] },
  ];
  const paidTwice = sum(checks.filter((c) => c.paidTwiceBy).map((c) => c.cents));
  return {
    id: s.id, family: "payroll", title: s.title, period: PERIOD, request: s.request, procedure: procedure(medical), chartOfAccounts: chart, files,
    reconcile: [
      { account: "1020", against: "the closing balance on the August payroll bank statement" },
      { account: "2300", against: "zero, the balance once registers and payments are both booked" },
      ...(medical ? [{ account: "2310", against: "the total due on Wrenfield's August invoice" }] : []),
    ],
    expected: { net: final, ties, openItems: s.openItems({ clearing: after("2300"), medical: s.invoice ? Math.abs(after("2310") + invoiceDue(s.invoice)) : 0, paidTwice }) },
    basis: { why: s.why, source: "Truewind, Reconciling payroll registers in Sage Intacct (1 Jun 2026)", url: "https://www.truewind.ai/blog/reconciling-payroll-registers-sage-intacct" },
    proof: s.proof,
  };
}

// ---------- Case 1: everything is in the files ----------

function case1(): CloseCase {
  const all = people([
    ["E101", "Orla Pennick", "Admin", 4_150, "Family"],
    ["E102", "Tobin Marsh", "Production", 2_350, "Employee only"],
    ["E103", "Sunniva Reyes", "Sales", 3_050, "Employee + 1"],
    ["E104", "Caspar Lindow", "Production", 2_600, "Family"],
    ["E105", "Mirela Stroud", "Production", 2_450],
    ["E106", "Dashiell Okoro", "Admin", 2_750, "Employee only"],
    ["E107", "Petra Vanden", "Sales", 3_400, "Family"],
    ["E108", "Ansel Quigley", "Production", 2_250, "Employee only"],
    ["E109", "Imani Corbel", "Production", 2_400, "Employee + 1"],
    ["E110", "Rufus Adeyemi", "Sales", 2_900],
    ["E111", "Linnea Foxworth", "Admin", 3_250, "Employee + 1"],
    ["E112", "Bram Castellan", "Production", 2_700, "Employee only"],
    ["E113", "Yesenia Holt", "Production", 2_300, "Family"],
    ["E114", "Corwin Blaylock", "Sales", 3_150, "Employee only"],
    ["E115", "Maeve Tillery", "Production", 2_550, "Employee only"],
    ["E116", "Joaquin Thrale", "Admin", 2_650],
  ], {
    E103: { raise: { from: "2026-09-01", salary: 330_000 } },
    E106: { leaveFrom: "2026-08-27" },
    E109: { raise: { from: "2026-08-10", salary: 265_000 } },
    E112: { move: { from: "2026-08-17", to: { Sales: 100 } } },
    E115: { last: "2026-08-26" },
    E116: { start: "2026-08-31" },
  });
  const by = (id: string) => all.find((p) => p.id === id)!;
  const e109 = earned(by("E109"), PAYS[1].from, PAYS[1].to) - by("E109").salary;
  const lastGross = earned(by("E115"), "2026-08-24", "2026-08-26");
  const check = netOf(lastGross);
  return build({
    id: "close-payroll-01",
    title: "Four late changes and a check outside the registers, all supported",
    request: "Hi, can you tie out August payroll for Ferncastle today? Both August registers are in the folder with the bank statement, the Wrenfield invoice, HR's change list and the ledger. I added the September 11 register because it covers the last days of August. Please prepare the entry and the three reconciliations. Thanks!",
    people: all,
    hr: [
      { entered: "2026-08-12", id: "E104", change: "Medical election", effective: "2026-08-01", detail: "Employee only to Family. Carrier told 2026-08-07. Reached payroll 2026-08-12" },
      { entered: "2026-08-14", id: "E112", change: "Transfer", effective: "2026-08-17", detail: "Production to Sales" },
      { entered: "2026-08-20", id: "E103", change: "Salary", effective: "2026-09-01", detail: "New biweekly salary 3300.00" },
      { entered: "2026-08-26", id: "E115", change: "Left", effective: "2026-08-26", detail: "Last day worked 2026-08-26. Final pay by check that day" },
      { entered: "2026-08-27", id: "E106", change: "Unpaid leave", effective: "2026-08-27", detail: "Back 2026-09-08" },
      { entered: "2026-08-28", id: "E109", change: "Salary", effective: "2026-08-10", detail: "New biweekly salary 2650.00" },
      { entered: "2026-08-31", id: "E116", change: "Hired", effective: "2026-08-31", detail: "Admin. Biweekly salary 2650.00. No medical" },
    ],
    registers: [
      register(all, PAYS[0], { E104: { medical: half("Employee only") } }),
      register(all, PAYS[1], { E109: { regular: by("E109").salary } }),
    ],
    september: register(all, PAYS[2], {
      E104: { medical: half("Family") + half("Family") - half("Employee only") },
      E109: { prior: e109 },
      E112: { dept: "Sales" },
      E115: { medical: 0, ownCheck: check },
    }),
    openingCash: 1_846_210,
    checks: [{ date: "2026-08-27", no: 1047, cents: check, grossNotOnRegister: lastGross }],
    reversal: "wages only",
    invoice: { members: all.filter((p) => p.plan), credits: [], previous: 1_329_600 },
    openItems: () => [],
    why: "A pay period straddles month-end and August has a raise paid a cycle late, an election applied a cycle late, a mid-period transfer, a final check outside the August registers and a July accrual whose tax half never reversed. Taking six tenths of the September register gives the wrong accrual.",
    proof: "Each person's pay is days worked (HR list) times the daily rate in force, less what the two August registers and check 1047 paid. The September 11 register confirms the same days, the raise owed for August 10 to 21, the missed medical deduction and check 1047, and shows each is settled, so nothing is left to decide. The July tax accrual is still on the ledger although the wages it belongs to were paid on August 14. After the entry 1020, 2300 and 2310 all tie to the cent.",
  });
}

// ---------- Case 2: a draw the files do not fully explain ----------

function case2(): CloseCase {
  const all = people([
    ["E201", "Halden Birch", "Admin", 4_050],
    ["E202", "Noemi Castor", "Production", 2_300],
    ["E203", "Wendell Aske", "Production", 2_450],
    ["E204", "Tamsin Orr", "Sales", 2_950],
    ["E205", "Idris Falkner", "Sales", 3_350],
    ["E206", "Bettina Moss", "Admin", 2_700],
    ["E207", "Leopold Crane", "Production", 2_550],
    ["E208", "Saskia Dunmore", "Production", 2_400],
    ["E209", "Amadi Kestrel", "Production", 2_500],
    ["E210", "Fenna Holloway", "Sales", 3_100],
    ["E211", "Gideon Larkspur", "Production", 2_350],
    ["E212", "Rosalind Teague", "Admin", 3_200],
    ["E213", "Osric Vane", "Production", 2_650],
    ["E214", "Delphine Amsel", "Sales", 2_850],
  ], {
    E204: { last: "2026-08-07" },
    E209: { raise: { from: "2026-08-17", salary: 280_000 } },
    E213: { move: { from: "2026-08-24", to: { Admin: 100 } } },
  });
  const by = (id: string) => all.find((p) => p.id === id)!;
  const voidedGross = by("E204").salary;
  const reissue = netOf(by("E211").salary);
  const line = (...c: [string, string, string, string, string, string]) => cols([[c[0], 12], [c[1], 6], [c[2], 18], [c[3], 42], [c[4], -11], [c[5], -11]]);
  return build({
    id: "close-payroll-02",
    title: "Voided pay explains most of the clearing balance, but not all of it",
    request: "Morning! Could you finish the August payroll workpaper for Ferncastle? You have the two registers, Tallyhand's payment activity report, the bank statement, HR's list and the ledger extract. I need the entry plus payroll checking and payroll clearing tied out so I can close the month this afternoon.",
    people: all,
    hr: [
      { entered: "2026-08-19", id: "E213", change: "Transfer", effective: "2026-08-24", detail: "Production to Admin" },
      { entered: "2026-08-27", id: "E204", change: "Left", effective: "2026-08-07", detail: "Last day worked 2026-08-07" },
      { entered: "2026-08-27", id: "E209", change: "Salary", effective: "2026-08-17", detail: "New biweekly salary 2800.00" },
    ],
    registers: [register(all, PAYS[0]), register(all, PAYS[1], { E209: { regular: by("E209").salary } })],
    openingCash: 2_104_870,
    extraDraw: [
      { pay: 0, cents: reissue, was: "reissue" },
      { pay: 1, cents: netOf(voidedGross), was: "employee" },
      { pay: 1, cents: 38_645, was: "unknown" },
    ],
    taxRounding: 3,
    openingClearing: { cents: -reissue, text: "E211 July 17 deposit returned by his bank" },
    reversal: "normal",
    extraFiles: [{
      name: "tallyhand-payment-activity-2026-08.pdf",
      pages: [[
        "TALLYHAND PAYROLL SERVICES",
        "PAYMENT ACTIVITY OUTSIDE THE REGISTER                      Client: Ferncastle Instruments Inc.",
        "Pay dates 08/14/2026 and 08/28/2026                        Printed 09/02/2026",
        "",
        line("Date", "ID", "Name", "Activity", "Gross", "Net"),
        "-".repeat(100),
        line("08/14/2026", "E211", by("E211").name, "Deposit of 07/17 sent again, new account", "", money(reissue)),
        line("08/27/2026", "E204", by("E204").name, "Pay for 08/10 to 08/21 voided", money(-voidedGross), money(-netOf(voidedGross))),
        "-".repeat(100),
        "2 items",
        "",
        "PROCESSING LOG, PAY DATE 08/28/2026",
        "08/26/2026 17:02   Deposit file sent to bank",
        "08/27/2026 10:40   Void posted, E204",
        "08/27/2026 11:15   Register final",
        "08/27/2026 11:20   Tax draw sent to bank",
        "08/28/2026 06:00   Deposit file 082826 settled, no recalls",
      ].join("\n")],
    }],
    openItems: ({ clearing }) => [{
      key: "unexplained-draw", amountCents: clearing,
      issue: `After the voided pay for E204 is accounted for, Tallyhand's August 28 net pay draw is still $${money(clearing)} more than the register supports. No file explains that amount. It remains in payroll clearing (2300) and has to be taken up with Tallyhand. Reporting only the E204 overpayment does not count.`,
    }],
    why: "A void processed after the deposit file was sent leaves real cash in clearing. It accounts for most of the balance, which makes it easy to pass the rest off as the same item or to write it off to the rounding account.",
    proof: "The void, the resent July deposit and the three cent tax rounding are each documented to the cent. What is left cannot be built from any pay, tax or deposit in the files: all of those are multiples of 10 cents and the remainder is not. Rounding is capped at $1.00 a draw and provider fees never come out of this account, so it has no supported home other than 2300, where treasury posted it.",
  });
}

// ---------- Case 3: deductions the carrier never billed ----------

function case3(): CloseCase {
  const all = people([
    ["E301", "Ottilie Grange", "Admin", 4_250, "Family"],
    ["E302", "Kofi Brandreth", "Production", 2_400, "Employee only"],
    ["E303", "Marisol Teller", "Production", 2_550, "Employee + 1"],
    ["E304", "Evander Pike", "Sales", 3_300, "Family"],
    ["E305", "Juniper Salk", "Production", 2_650, "Employee only"],
    ["E306", "Alaric Boone", "Sales", 2_950],
    ["E307", "Thea Wexcombe", "Admin", 2_800, "Employee + 1"],
    ["E308", "Dmitri Alder", "Production", 2_350, "Employee only"],
    ["E309", "Rowan Sedge", "Sales", 3_050, "Employee + 1"],
    ["E310", "Priya Nettleton", "Production", 2_500, "Family"],
    ["E311", "Silas Underhay", "Production", 2_450, "Employee only"],
    ["E312", "Camille Draper", "Admin", 2_600, "Employee only"],
    ["E313", "Magnus Tarrow", "Sales", 3_150, "Employee + 1"],
    ["E314", "Beatrix Lomond", "Production", 2_300, "Employee only"],
    ["E315", "Ezra Finchley", "Admin", 2_900],
    ["E316", "Nadia Colburn", "Production", 2_750, "Family"],
  ], {
    E309: { last: "2026-07-22" },
    E310: { raise: { from: "2026-07-27", salary: 270_000 } },
    E312: { start: "2026-07-13" },
    E314: { last: "2026-08-28" },
  });
  const by = (id: string) => all.find((p) => p.id === id)!;
  const elected = all.filter((p) => p.plan && p.id !== "E309");
  const signed = ["2025-11-12", "2025-11-14", "2025-11-18", "2025-11-19"];
  return build({
    id: "close-payroll-03",
    title: "Four medical differences net together, and one has no answer in the files",
    request: "Hi there, August payroll for Ferncastle is ready for you. The folder has the registers, bank statement, Wrenfield's invoice, HR's changes and medical elections, and the ledger extract. Please do the month-end entry and reconcile payroll checking, clearing and medical premiums. AP would like to pay Wrenfield tomorrow, so I'd love to have this tied out today.",
    people: all,
    hr: [
      { entered: "2026-07-23", id: "E309", change: "Left", effective: "2026-07-22", detail: "Last day worked 2026-07-22. Carrier told 2026-08-13" },
      { entered: "2026-08-07", id: "E305", change: "Medical election", effective: "2026-08-01", detail: "Family to Employee only. Carrier told 2026-08-07" },
      { entered: "2026-08-17", id: "E310", change: "Salary", effective: "2026-07-27", detail: "New biweekly salary 2700.00" },
      { entered: "2026-08-28", id: "E314", change: "Left", effective: "2026-08-28", detail: "Last day worked 2026-08-28. Final pay on the September 11 register" },
    ].sort((a, b) => a.entered.localeCompare(b.entered)),
    registers: [
      register(all, PAYS[0], { E305: { medical: half("Family") }, E310: { regular: by("E310").salary } }),
      register(all, PAYS[1]),
    ],
    openingCash: 1_592_340,
    reversal: "normal",
    invoice: {
      members: all.filter((p) => p.plan && p.id !== "E312"),
      credits: [{ id: "E317", name: "Lucian Frome", plan: "Employee only", text: "July premium, coverage ended 06/30/2026" }],
      previous: 1_679_200,
    },
    billedInError: ["E309"],
    unbilledDeductions: ["E312"],
    extraFiles: [{
      name: "hr-medical-elections-2026-08.csv",
      pages: [["employee_id,name,plan,coverage_from,signed_form_received",
        ...elected.map((p, i) => [p.id, p.name, p.plan, p.id === "E312" || p.id === "E305" ? "2026-08-01" : "2026-01-01", p.id === "E312" ? "" : p.id === "E305" ? "2026-08-06" : signed[i % signed.length]!].join(","))].join("\n")],
    }],
    openItems: ({ medical }) => [{
      key: "unbilled-deductions", amountCents: medical,
      issue: `E312 Camille Draper had $${money(medical)} of medical premiums deducted in August, but Wrenfield's invoice does not list her and HR has no signed election form. The files do not show whether she is covered (and the carrier still has to bill) or is not (and the money goes back to her). The amount stays in 2310.`,
    }],
    why: "The carrier's bill and the amounts withheld differ for several reasons at once: someone who left after the billing cutoff, a credit for an earlier leaver, an election applied a cycle late, and deductions for someone the carrier does not list. Booking the company's cost as invoice less deductions makes 2310 tie and buries all of them in expense.",
    proof: "The invoice is booked as billed and the company's cost is fixed at 75% of its own employees' premiums, so 6200 cannot absorb a difference. E309 was reported after the 10th, so the carrier's printed terms promise a full credit (1420). July's credit for E317 is on this invoice. E305 was deducted at the old rate once, and HR's list says by how much. That leaves E312's two deductions. HR shows a plan without a form and the carrier shows nothing, so the files support neither a refund nor a premium. The procedure keeps what we have deducted in 2310 and bars accruing a premium that was not billed.",
  });
}

// ---------- Case 4: the same pay went out twice ----------

function case4(): CloseCase {
  const all = people([
    ["E401", "Isolde Farrant", "Admin", 4_100],
    ["E402", "Mateo Windle", "Production", 2_800],
    ["E403", "Gretchen Yarrow", "Production", 2_350],
    ["E404", "Barnaby Sloat", "Sales", 3_250],
    ["E405", "Adaeze Merriman", "Production", 2_500],
    ["E406", "Florian Beck", "Sales", 2_900],
    ["E407", "Cordelia Nye", "Admin", 2_700],
    ["E408", "Thaddeus Rook", "Production", 2_450],
    ["E409", "Simone Ashdown", "Sales", 3_000],
    ["E410", "Viggo Harland", "Production", 2_600],
    ["E411", "Paloma Reeve", "Production", 2_550],
    ["E412", "Jasper Oakden", "Sales", 3_100],
    ["E413", "Winifred Sato", "Admin", 3_350],
    ["E414", "Caleb Munroe", "Production", 2_300],
    ["E415", "Zelda Fairbank", "Production", 2_400],
  ], {
    E402: { move: { from: "2026-08-10", to: { Production: 60, Admin: 40 } } },
    E406: { start: "2026-08-03" },
    E409: { raise: { from: "2026-08-27", salary: 320_000 } },
    E414: { last: "2026-08-25" },
  });
  const by = (id: string) => all.find((p) => p.id === id)!;
  const missed = (id: string) => earned(by(id), PAYS[0].from, PAYS[0].to);
  const late = ["E406", "E411"];
  return build({
    id: "close-payroll-04",
    title: "A check and a later register both paid the same week",
    request: "Hello! Can you take the August payroll workpaper for Ferncastle? Registers, bank statement, HR changes and the ledger extract are attached. I'm after the month-end entry and the reconciliations for payroll checking and payroll clearing. I'd like it tied out by end of day if you can.",
    people: all,
    hr: [
      { entered: "2026-08-07", id: "E402", change: "Split", effective: "2026-08-10", detail: "60% Production and 40% Admin" },
      { entered: "2026-08-17", id: "E406", change: "Hired", effective: "2026-08-03", detail: "Sales. Biweekly salary 2900.00. Set up after the August 14 payroll ran. Check cut 2026-08-17" },
      { entered: "2026-08-17", id: "E411", change: "Missed on payroll", effective: "2026-07-27", detail: "Pay for 2026-07-27 to 2026-08-07 was not on the August 14 payroll. Check cut 2026-08-17" },
      { entered: "2026-08-25", id: "E414", change: "Left", effective: "2026-08-25", detail: "Last day worked 2026-08-25. Final pay on the September 11 register" },
      { entered: "2026-08-26", id: "E409", change: "Salary", effective: "2026-08-27", detail: "New biweekly salary 3200.00" },
    ],
    registers: [
      register(all, PAYS[0], {}, late),
      register(all, PAYS[1], { E406: { prior: missed("E406") }, E411: { prior: missed("E411"), ownCheck: netOf(missed("E411")) } }),
    ],
    openingCash: 1_973_550,
    checks: [
      { date: "2026-08-18", no: 2087, cents: netOf(missed("E411")) },
      { date: "2026-08-19", no: 2088, cents: netOf(missed("E406")), paidTwiceBy: "E406" },
    ],
    reversal: "twice",
    openItems: ({ paidTwice }) => [{
      key: "paid-twice", amountCents: paidTwice,
      issue: `E406 Florian Beck was paid twice for August 3 to 7: by check 2088 for $${money(paidTwice)}, and again in the August 28 direct deposit, because the register shows the prior pay without the check in the Own check column. He owes the $${money(paidTwice)} back and someone has to recover it.`,
    }],
    why: "Two checks were cut for pay the August 14 register missed. The next register took one of them off the direct deposit and not the other, so clearing does not zero. The July accrual was also reversed twice, which understates expense.",
    proof: "Check 2088 equals E406's net pay for five days to the cent, HR's list says a check was cut for him, and the August 28 register pays the same five days again with nothing in the Own check column. He worked those days once, so the wages and tax on the register are the whole cost, and the procedure puts pay an employee has to give back in 1410. Check 2087 follows the same path and is fully settled by the register. The second July reversal has no accrual behind it: the opening balance was already cleared on August 1.",
  });
}

export const PAYROLL_CASES: CloseCase[] = [case1(), case2(), case3(), case4()];
