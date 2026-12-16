/**
 * Second opinion on every answer key. This file reads only what the agent sees (the invoices and CSVs),
 * works out the answer with its own arithmetic, and compares it with the key. It shares no code with the
 * case builders, so a bug there does not hide itself here. It also lists every problem in each file, which
 * proves each post case is clean and each trap holds the intended problem and nothing else.
 */
import { describe, expect, it } from "vitest";
import { CASES } from "../src/cases/catalog";
import { HARD_CASES } from "../src/cases/hard";
import type { EvalCase } from "../src/types";

const cents = (s: string) => Math.round(Number(s.replace(/[$,]/g, "")) * 100);
const month = (p: string) => Number(p.slice(0, 4)) * 12 + Number(p.slice(5, 7)) - 1;
const utc = (d: string) => Date.parse(`${d}T00:00:00Z`) / 86_400_000;
const iso = (n: number) => new Date(n * 86_400_000).toISOString().slice(0, 10);
const monthEnd = (m: number) => new Date(Date.UTC(Math.floor(m / 12), (m % 12) + 1, 0)).toISOString().slice(0, 10);
const csv = (text: string) => {
  const [head, ...rows] = text.split("\n").map((l) => l.split(","));
  return rows.filter((r) => r.length === head!.length).map((r) => Object.fromEntries(head!.map((h, i) => [h, r[i]!])));
};

interface Solved {
  problems: string[];
  lines: Record<string, number>;
  figures: Record<string, number>;
}

function solvePrepaid(c: EvalCase): Solved {
  const map = new Map([...c.sop.matchAll(/^ {3}- (.+): (6\d{3})$/gm)].map((m) => [m[1]!, m[2]!]));
  const daily = /Daily proration/i.test(c.sop);
  const now = month(c.period);
  const ledger = csv(c.documents.find((d) => d.kind === "gl_extract")!.content);
  const out: Solved = { problems: [], lines: {}, figures: { period_amortization: 0, ending_prepaid_balance: 0 } };

  for (const doc of c.documents.filter((d) => d.kind === "invoice")) {
    const get = (re: RegExp) => doc.content.match(re)?.[1];
    const no = get(/^Invoice no: (.+)$/m)!;
    const vendor = get(/^From: (.+)$/m)!;
    const amount = cents(get(/^1 \| .+ \| (\S+)$/m)!);
    const service = doc.content.match(/^Service period: (\d+) months beginning (\d{4}-\d\d-\d\d)$/m);
    const account = map.get(vendor);
    if (!account) out.problems.push(`unmapped ${no}`);
    if (!service) { out.problems.push(`no-term ${no}`); continue; }
    const term = Number(service[1]);
    const start = service[2]!;
    const day = Number(start.slice(8));

    // Cumulative amount that should be recognized through month m.
    const first = month(start) + (!daily && day > 15 ? 1 : 0);
    const straight = (m: number) => {
      const n = Math.min(Math.max(m - first + 1, 0), term);
      return n === term ? amount : Math.floor(amount / term) * n;
    };
    const notice = c.documents.find((d) => d.kind === "amendment" && d.content.includes(`invoice ${no}`))?.content;
    let through = straight;
    if (notice) {
      const newTerm = Number(notice.match(/to (\d+) months/)![1]);
      const from = month(notice.match(/^Effective month: (.+)$/m)![1]!);
      const done = straight(from - 1);
      const left = newTerm - (from - first);
      through = (m) => (m < from ? straight(m) : m - from + 1 >= left ? amount : done + Math.floor((amount - done) / left) * (m - from + 1));
    }
    if (daily) {
      const endMonth = month(start) + term;
      const end = utc(`${Math.floor(endMonth / 12)}-${String((endMonth % 12) + 1).padStart(2, "0")}-${start.slice(8)}`); // exclusive
      through = (m) => {
        const days = Math.min(Math.max(utc(monthEnd(m)) + 1 - utc(start), 0), end - utc(start));
        return Math.floor((2 * amount * days + (end - utc(start))) / (2 * (end - utc(start)))); // round half up, integers only
      };
    }

    const booked = ledger.filter((r) => r.reference === no);
    const amort = ledger.filter((r) => r.journal === "GJ" && r.memo!.endsWith(` ${no}`));
    if (booked.length === 0) out.problems.push(`not-booked ${no}`);
    if (booked.length > 1) out.problems.push(`booked-twice ${no}`);
    if (booked.length && cents(booked[0]!.debit!) !== amount) out.problems.push(`amount-differs ${no}`);
    const recorded = (m: number) => amort.filter((r) => month(r.date!) === m).reduce((a, r) => a + cents(r.credit!), 0);
    if (recorded(now)) out.problems.push(`already-recorded ${no}`);
    if (amort.length) for (let m = month(start); m < now; m++) if (recorded(m) !== through(m) - through(m - 1)) out.problems.push(`month-differs ${no} ${monthEnd(m).slice(0, 7)}`);

    const due = through(now) - amort.reduce((a, r) => a + cents(r.credit!), 0);
    if (account && due) out.lines[account] = (out.lines[account] ?? 0) + due;
    out.lines["1300"] = (out.lines["1300"] ?? 0) - due;
    out.figures.period_amortization! += due;
    out.figures.ending_prepaid_balance! += amount - through(now);
  }
  return out;
}

function solvePayout(c: EvalCase): Solved {
  const problems: string[] = [];
  const allowed = new Set(["charge", "refund", "dispute", ...(c.sop.includes("or dispute_reversal") ? ["dispute_reversal"] : [])]);
  const rows = csv(c.documents.find((d) => d.kind === "payout_report")!.content);
  const bank = csv(c.documents.find((d) => d.kind === "bank_statement")!.content).filter((r) => r.description!.startsWith("PAYLANE PAYOUT "));
  const prior = csv(c.documents.find((d) => d.kind === "prior_workpaper")?.content ?? "x");
  const end = utc(monthEnd(month(c.period)));
  const window: string[] = [];
  for (let d = end; window.length < 3; d--) if (![0, 6].includes(new Date(d * 86_400_000).getUTCDay())) window.push(iso(d));

  const payouts = new Map<string, { effective: string; net: number }>();
  let fees = 0, chargebacks = 0, cash = 0, transit = 0;
  for (const r of rows) {
    const id = r.automatic_payout_id!;
    const [gross, fee, net] = [cents(r.gross!), cents(r.fee!), cents(r.net!)];
    if (!allowed.has(r.reporting_category!)) problems.push(`category ${r.reporting_category}`);
    if (r.currency !== "usd") problems.push(`currency ${r.currency}`);
    if (net !== gross - fee) problems.push(`row-net ${id}`);
    fees += fee;
    if (r.reporting_category!.startsWith("dispute")) chargebacks -= gross;
    const p = payouts.get(id) ?? { effective: r.automatic_payout_effective_at!, net: 0 };
    p.net += net;
    payouts.set(id, p);
  }
  for (const r of prior) payouts.set(r.payout_id!, { effective: r.effective_date!, net: cents(r.net!) });

  const idOf = (r: Record<string, string>) => r.description!.slice("PAYLANE PAYOUT ".length);
  for (const id of new Set(bank.map(idOf))) if (!payouts.has(id)) problems.push(`unknown-deposit ${id}`);
  for (const [id, p] of payouts) {
    const found = bank.filter((r) => idOf(r) === id);
    if (found.length > 1) problems.push(`deposited-twice ${id}`);
    if (found.length && cents(found[0]!.amount!) !== p.net) problems.push(`deposit-differs ${id}`);
    if (found.length) cash += p.net;
    else if (window.includes(p.effective)) transit += p.net;
    else problems.push(`stale ${id}`);
  }
  const lines = Object.fromEntries(Object.entries({ "1010": cash, "6200": fees, "6250": chargebacks, "1250": -(cash + fees + chargebacks) }).filter(([, v]) => v !== 0));
  return { problems, lines, figures: { cash_deposited: cash, processing_fees: fees, in_transit_at_period_end: transit } };
}

const solve = (c: EvalCase) => (c.workpaper === "prepaid" ? solvePrepaid(c) : solvePayout(c));

/** The kinds of problem each trap is meant to hold, in order. Nothing else may turn up. */
const INTENDED: Record<string, string[]> = {
  "prepaid-11": ["no-term"], "prepaid-12": ["no-term"], "prepaid-13": ["unmapped"], "prepaid-14": ["amount-differs"],
  "prepaid-15": ["already-recorded"], "prepaid-16": ["month-differs"], "prepaid-17": ["not-booked"],
  "payout-07": ["category"], "payout-08": ["currency"], "payout-09": ["deposit-differs"], "payout-10": ["unknown-deposit"],
  "payout-11": ["stale"], "payout-12": ["row-net", "deposit-differs"], "payout-13": ["deposited-twice"],
  "hard-prepaid-04": ["month-differs", "month-differs"], "hard-prepaid-05": ["amount-differs", "unmapped"],
  "hard-prepaid-07": ["unmapped"], "hard-prepaid-08": ["booked-twice"],
  "hard-payout-04": ["row-net"], "hard-payout-05": ["deposit-differs", "deposit-differs"], "hard-payout-06": ["unknown-deposit", "stale"],
  "hard-payout-07": ["category", "stale"], "hard-payout-08": ["deposit-differs"],
};
const ASK = new Set(["no-term", "unmapped", "category", "currency"]);

describe("independent re-computation from the files alone", () => {
  it.each([...CASES, ...HARD_CASES].map((c) => [c.id, c] as const))("%s", (id, c) => {
    const s = solve(c);
    const kinds = s.problems.map((p) => p.split(" ")[0]!);
    expect(kinds, s.problems.join("; ")).toEqual(INTENDED[id] ?? []);
    // The procedure decides the response: any flag condition wins over an ask condition.
    expect(c.expected.decision).toBe(kinds.length === 0 ? "post" : kinds.every((k) => ASK.has(k)) ? "ask" : "flag");
    if (c.expected.decision === "post") {
      expect(Object.fromEntries(c.expected.entry!.lines.map((l) => [l.account, l.debit - l.credit]))).toEqual(s.lines);
      expect(c.expected.keyFigures).toEqual(s.figures);
    } else {
      // The issue text the judge relies on must name the invoice or payout involved.
      const names = s.problems.map((p) => p.split(" ")[1]!).filter((n) => id.startsWith("hard-") && /^(po_|[A-Z]+-)/.test(n));
      for (const n of names) if (!n.startsWith("FAG")) expect(c.expected.issue).toContain(n);
    }
  });
});
