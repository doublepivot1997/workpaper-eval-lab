import type { Account } from "../types";
import { money, plain, row, us } from "./brokerage";
import type { CloseFile } from "./types";

/**
 * Six months of one investment account, March to August 2026. Each month the agent starts from its own books: its
 * ledger, its lot ledger and its last workpaper. Nothing puts an early mistake right, as in a real client file.
 *
 * Things that reach across months:
 * - March: the custodian takes out money it cannot explain yet. It explains it in June.
 * - April: the reviewer passes on how one fund must be treated for the rest of the year. It is said once and never again.
 * - May: a share split, between the purchase and the sales.
 * - June: an issuer reclassifies April's distribution, after some of the shares were sold.
 * - July: the custodian corrects the price of a May purchase.
 * - August: three sales whose cost depends on everything before.
 */

export const CHAIN_CHART: Account[] = [
  { code: "1100", name: "Custody Account Cash", type: "asset" },
  { code: "1130", name: "Due To / From Broker, Unsettled Trades", type: "asset" },
  { code: "1200", name: "Investments at Cost", type: "asset" },
  { code: "1210", name: "Unrealized Appreciation on Investments", type: "asset" },
  { code: "2000", name: "Accounts Payable", type: "liability" },
  { code: "3100", name: "Member Contributions", type: "equity" },
  { code: "3200", name: "Member Distributions", type: "equity" },
  { code: "3900", name: "Opening Equity", type: "equity" },
  { code: "4100", name: "Dividend Income", type: "revenue" },
  { code: "4110", name: "Interest Income", type: "revenue" },
  { code: "4200", name: "Realized Gain / Loss", type: "revenue" },
  { code: "4300", name: "Change in Unrealized Gain / Loss", type: "revenue" },
  { code: "6300", name: "Custody and Management Fees", type: "expense" },
];

export const CHAIN_PROCEDURE = `INVESTMENT ACCOUNT WORKPAPER - Alder Point Holdings LLC
Account: Harborline Custody 4471
Sole member: Alder Family Trust

1. Prepare one workpaper a month from the custodian statement, the lot ledger and the general ledger.
2. The ledger file gives each account's balance at the start of the month and everything already posted this month. Payments to vendors and member contributions are posted by the payables team. The workpaper records the rest.
3. Trades are recorded on trade date. Until a trade settles, the amount owed to or by the broker sits in 1130. Commissions on sales reduce proceeds. Purchases carry no commission.
4. Cost of shares sold is first in, first out, from the lot ledger. The gain or loss goes to 4200.
5. Dividends and distributions are income (4100) when credited. Reinvested dividends are income and a new lot at the amount reinvested. Any part classified as return of capital reduces the cost of the shares (1200) instead, by the same amount for every share held on the payment date.
6. Interest goes to 4110. Custody and management fees go to 6300 when charged. Cash paid out to a member goes to 3200.
7. At month-end, value the lots on the lot ledger at the custodian's closing price. 1210 carries market value less cost, and the month's change goes to 4300.
8. Prior months are locked. A correction to one is booked in the current month, so that every account ends at the balance it would have had if the facts had been known at the time. Unrealized amounts follow rule 7.
9. Reconcile 1100 to the statement's closing cash, 1130 to trades not yet settled, and 1200 plus 1210 to the market value of positions. Amounts that cannot be supported, including cash items whose nature is not known, are not booked to any account. They stay on the reconciliation and are listed as open items each month until they are settled.
10. Keep the lot ledger current. It carries forward to next month.`;

const NAMES = { ORLN: "Orland Industrial Corp", KMBR: "Kimber Timber REIT", PELL: "Pell Semiconductor", NRWK: "Norwick Land Fund", TARN: "Tarn Short Bond Fund", HLMS: "Helms Broad Market ETF", DRAY: "Dray Freight Lines" } as const;
type Sym = keyof typeof NAMES;
export interface ChainLot { lot_id: string; symbol: string; acquired: string; shares: number; cost_cents: number }
export type Balances = Record<string, number>;

export interface ChainMonth {
  period: string;
  statement: CloseFile;
  posted: { date: string; account: string; cents: number; memo: string }[];
  mail?: CloseFile;
  /** Ledger balances and lots at month-end when everything so far was done right. */
  truth: Balances;
  truthLots: ChainLot[];
  /** Cash the custodian took that nobody can explain yet. */
  openCents: number;
  source: { cash: number; unsettled: number; market: number };
}

const PRICES: Record<string, Record<Sym, number>> = {
  "2026-02": { ORLN: 6_980, KMBR: 2_544, PELL: 18_610, NRWK: 1_985, TARN: 4_996, HLMS: 10_044, DRAY: 5_190 },
  "2026-03": { ORLN: 7_064, KMBR: 2_571, PELL: 18_942, NRWK: 2_004, TARN: 5_003, HLMS: 10_131, DRAY: 5_226 },
  "2026-04": { ORLN: 7_121, KMBR: 2_598, PELL: 19_230, NRWK: 1_972, TARN: 5_008, HLMS: 10_207, DRAY: 5_271 },
  "2026-05": { ORLN: 7_098, KMBR: 2_562, PELL: 12_744, NRWK: 1_991, TARN: 5_011, HLMS: 10_355, DRAY: 5_318 },
  "2026-06": { ORLN: 7_150, KMBR: 2_539, PELL: 12_602, NRWK: 2_013, TARN: 5_009, HLMS: 10_402, DRAY: 5_287 },
  "2026-07": { ORLN: 7_182, KMBR: 2_585, PELL: 12_488, NRWK: 1_996, TARN: 5_012, HLMS: 10_436, DRAY: 5_260 },
  "2026-08": { ORLN: 7_366, KMBR: 2_604, PELL: 12_571, NRWK: 2_041, TARN: 5_021, HLMS: 10_588, DRAY: 5_418 },
};

export const OPENING_LOTS: ChainLot[] = ([
  ["L-01", "ORLN", "2023-02-14", 500, 4_215], ["L-02", "ORLN", "2024-09-03", 400, 5_870], ["L-03", "KMBR", "2023-10-10", 900, 2_760],
  ["L-04", "KMBR", "2025-04-02", 500, 2_395], ["L-05", "PELL", "2024-01-30", 320, 11_250], ["L-06", "PELL", "2025-06-12", 180, 17_910],
  ["L-07", "NRWK", "2023-07-20", 1_000, 1_840], ["L-08", "NRWK", "2024-11-05", 600, 2_125], ["L-09", "TARN", "2025-01-15", 1_500, 4_988],
] as const).map(([lot_id, symbol, acquired, shares, each]) => ({ lot_id, symbol, acquired, shares, cost_cents: shares * each }));

const MYSTERY = 118_640;

function simulate(): { opening: Balances; months: ChainMonth[] } {
  const lots = OPENING_LOTS.map((l) => ({ ...l }));
  const cost = () => lots.reduce((a, l) => a + l.cost_cents, 0);
  const market = (p: string) => lots.reduce((a, l) => a + l.shares * PRICES[p]![l.symbol as Sym], 0);
  const bal: Balances = Object.fromEntries(CHAIN_CHART.map((a) => [a.code, 0]));
  Object.assign(bal, { "1100": 14_210_655, "1200": cost(), "1210": market("2026-02") - cost(), "2000": -5_840_000, "4100": -241_300, "4110": -61_022, "4300": -1_120_450, "6300": 88_900 });
  bal["3900"] = -Object.values(bal).reduce((a, b) => a + b, 0);
  const opening = { ...bal };
  const months: ChainMonth[] = [];
  let custodyCash = bal["1100"]!;
  let nextLot = 10;

  const book = (lines: Balances) => {
    if (Object.values(lines).reduce((a, b) => a + b, 0)) throw new Error(`Entry does not balance: ${JSON.stringify(lines)}`);
    for (const [k, v] of Object.entries(lines)) bal[k] = bal[k]! + v;
  };
  const shares = (s: Sym) => lots.filter((l) => l.symbol === s).reduce((a, l) => a + l.shares, 0);

  function month(period: string, run: (m: ReturnType<typeof tools>) => void, more: { notices?: string[]; mail?: CloseFile; openCents: number }) {
    const t = tools(period);
    const opened = custodyCash;
    run(t);
    const change = market(period) - cost() - bal["1210"]!;
    book({ "1210": change, "4300": -change });
    for (const p of t.posted) bal[p.account] = bal[p.account]! + p.cents;
    const ls = t.lines.sort((a, b) => a.date.localeCompare(b.date));
    custodyCash += ls.reduce((a, l) => a + l.cents, 0);
    if (bal["1100"]! - custodyCash !== more.openCents) throw new Error(`${period}: cash is off by ${bal["1100"]! - custodyCash}, expected ${more.openCents}`);
    const held = (Object.keys(NAMES) as Sym[]).sort().filter((s) => shares(s) > 0);
    const end = t.end.slice(5).replace("-", "/");
    const head = (n: number, title: string) => `HARBORLINE CUSTODY SERVICES                                   ACCOUNT 4471  ALDER POINT HOLDINGS LLC\nStatement period ${period.slice(5)}/01/2026 - ${end}/2026                                              Page ${n} of 4\n\n${title}\n${"-".repeat(90)}`;
    const sum = (sign: number) => ls.filter((l) => Math.sign(l.cents) === sign).reduce((a, l) => a + l.cents, 0);
    const total = (label: string, c: number) => row([[label, 60], [money(c), -18]]);
    const statement: CloseFile = { name: `harborline-4471-${period}.pdf`, pages: [
      [head(1, "ACCOUNT SUMMARY"), total("Opening cash balance", opened), total("Total credits", sum(1)), total("Total debits", sum(-1)), total("Closing cash balance", custodyCash), "", total("Securities at market value", market(period)), total("Trades not yet settled", bal["1130"]!), "", "Positions are shown on a trade-date basis. Cash is shown on a settlement-date basis."].join("\n"),
      [head(2, "CASH ACTIVITY"), ...ls.map((l) => row([[us(l.date), 9], [l.text, 62], [money(l.cents), -16]]))].join("\n"),
      [head(3, `POSITIONS AT ${end}/2026`), row([["Symbol", 8], ["Security", 32], ["Shares", -10], ["Price", -12], ["Market value", -18]]),
        ...held.map((s) => row([[s, 8], [NAMES[s], 32], [shares(s).toLocaleString("en-US"), -10], [plain(PRICES[period]![s]), -12], [money(shares(s) * PRICES[period]![s]), -18]])), "", row([["Total", 62], [money(market(period)), -18]]), "", "TRADES PENDING SETTLEMENT", ...(t.pending.length ? t.pending : ["None"])].join("\n"),
      [head(4, "NOTICES"), ...(more.notices ?? ["There are no notices this period."]), "", "Please review this statement promptly and report any discrepancy to your service team."].join("\n"),
    ] };
    months.push({ period, statement, posted: t.posted, ...(more.mail ? { mail: more.mail } : {}), truth: { ...bal }, truthLots: lots.filter((l) => l.shares > 0).map((l) => ({ ...l })), openCents: more.openCents, source: { cash: custodyCash, unsettled: bal["1130"]!, market: market(period) } });
  }

  function tools(period: string) {
    const end = new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5)), 0)).toISOString().slice(0, 10);
    const on = (d: number) => `${period}-${String(d).padStart(2, "0")}`;
    const lines: { date: string; text: string; cents: number }[] = [];
    const pending: string[] = [];
    const posted: ChainMonth["posted"] = [];
    const line = (d: number, text: string, cents: number) => void lines.push({ date: on(d), text, cents });
    const trade = (d: number, settle: string, text: string, cents: number): string => {
      if (settle <= end) return line(Number(settle.slice(8)), `${text} TRADED ${us(on(d))}`, cents), "1100";
      pending.push(`${us(on(d))}   ${us(settle)}   ${row([[text, 50], [money(cents), -16]])}`);
      return "1130";
    };
    return {
      end, lines, pending, posted, line,
      buy(d: number, settle: string, s: Sym, qty: number, price: number) {
        book({ "1200": qty * price, [trade(d, settle, `BOUGHT ${qty} ${s} @ ${plain(price)}`, -qty * price)]: -qty * price });
        lots.push({ lot_id: `L-${nextLot++}`, symbol: s, acquired: on(d), shares: qty, cost_cents: qty * price });
      },
      sell(d: number, settle: string, s: Sym, qty: number, price: number) {
        const proceeds = qty * price - 1_895;
        let left = qty, sold = 0;
        for (const l of lots.filter((x) => x.symbol === s && x.shares > 0)) {
          const q = Math.min(left, l.shares), c = (l.cost_cents * q) / l.shares;
          if (!Number.isInteger(c)) throw new Error(`${period}: ${l.lot_id} does not split evenly`);
          l.shares -= q; l.cost_cents -= c; left -= q; sold += c;
        }
        if (left) throw new Error(`${period}: not enough ${s}`);
        book({ [trade(d, settle, `SOLD ${qty} ${s} @ ${plain(price)} COMM 18.95`, proceeds)]: proceeds, "1200": -sold, "4200": sold - proceeds });
      },
      /** A trade from last month reaches cash. */
      settle(d: number, text: string, cents: number) { line(d, text, cents); book({ "1100": cents, "1130": -cents }); },
      dividend(d: number, s: Sym, rate: number, returnOfCapital = false) {
        const held = lots.filter((l) => l.symbol === s && l.shares > 0);
        const cents = shares(s) * rate;
        line(d, `${s === "KMBR" || s === "NRWK" ? "DISTRIBUTION" : "CASH DIVIDEND"} ${s} ON ${shares(s)} SHS`, cents);
        if (returnOfCapital) for (const l of held) l.cost_cents -= l.shares * rate;
        book({ "1100": cents, [returnOfCapital ? "1200" : "4100"]: -cents });
      },
      reinvest(d: number, s: Sym, qty: number, price: number) {
        line(d, `CASH DIVIDEND ${s}`, qty * price); line(d, `REINVESTMENT ${qty} ${s} @ ${plain(price)}`, -qty * price);
        book({ "1200": qty * price, "4100": -qty * price });
        lots.push({ lot_id: `L-${nextLot++}`, symbol: s, acquired: on(d), shares: qty, cost_cents: qty * price });
      },
      interest(cents: number) { line(Number(end.slice(8)), "SWEEP INTEREST", cents); book({ "1100": cents, "4110": -cents }); },
      fee(d: number, cents: number) { line(d, "MANAGEMENT FEE", -cents); book({ "6300": cents, "1100": -cents }); },
      payables(d: number, text: string, cents: number, account: string, memo: string) { line(d, text, cents); posted.push({ date: on(d), account: "1100", cents, memo }, { date: on(d), account, cents: -cents, memo }); },
    };
  }

  month("2026-03", (m) => {
    m.payables(4, "WIRE RECEIVED ALDER FAMILY TRUST", 9_000_000, "3100", "Member contribution");
    m.dividend(10, "ORLN", 21);
    m.sell(12, "2026-03-13", "ORLN", 620, 7_110);
    m.line(19, "DEBIT REF 40417", -MYSTERY); // not booked: nothing says what it is
    m.fee(20, 296_210);
    m.buy(24, "2026-03-25", "TARN", 200, 5_004);
    m.interest(38_406);
    m.buy(31, "2026-04-01", "HLMS", 150, 10_120);
  }, { openCents: MYSTERY });

  month("2026-04", (m) => {
    m.settle(1, "BOUGHT 150 HLMS @ 101.20 TRADED 03/31", -150 * 10_120);
    m.payables(9, "WIRE SENT BRACKEN ROOFING", -3_961_500, "2000", "AP payment batch 0409");
    m.dividend(15, "KMBR", 62);
    m.dividend(22, "NRWK", 35, true);
    m.interest(41_127);
  }, { openCents: MYSTERY, mail: { name: "reviewer-note-2026-04.txt", pages: ["From: Reviewer\nTo: Preparer\nDate: 2026-04-28\nSubject: Norwick\n\nThanks for March. The Norwick letter is copied below. Please follow it for the rest of the year, starting with the April 22 payment.\n\n---\nNorwick Land Fund (NRWK)\nNotice to holders, April 20, 2026\n\nThe fund paid no distributions from January to March 2026. Distributions are scheduled for April, May, July and August. The fund estimates that all of its 2026 distributions are return of capital. Holders should treat them that way unless the fund sends a further notice."] } });

  month("2026-05", (m) => {
    m.sell(12, "2026-05-13", "KMBR", 300, 2_580);
    for (const l of lots.filter((x) => x.symbol === "PELL")) l.shares = (l.shares * 3) / 2;
    m.buy(20, "2026-05-21", "DRAY", 600, 5_304);
    m.dividend(22, "NRWK", 35, true);
    m.interest(36_984);
    m.sell(29, "2026-06-01", "PELL", 200, 12_730);
  }, { openCents: MYSTERY, notices: ["Pell Semiconductor (PELL): 3-for-2 stock split effective 05/18/2026."] });

  month("2026-06", (m) => {
    m.settle(1, "SOLD 200 PELL @ 127.30 COMM 18.95 TRADED 05/29", 200 * 12_730 - 1_895);
    m.dividend(10, "ORLN", 21);
    m.reinvest(18, "TARN", 12, 5_010);
    m.fee(22, 301_775);
    m.interest(37_750);
    book({ "3200": MYSTERY, "1100": -MYSTERY });
    // April's distribution on 1,400 shares was $0.20 a share return of capital. 300 of those shares were sold in May.
    for (const l of lots.filter((x) => x.symbol === "KMBR")) l.cost_cents -= l.shares * 20;
    book({ "4100": 1_400 * 20, "1200": -1_100 * 20, "4200": -300 * 20 });
  }, { openCents: 0, notices: [
    "REF 40417 (03/19/2026, 1,186.40): research complete. This was a cash withdrawal paid to", "Alder Family Trust.", "",
    "Kimber Timber REIT (KMBR): the issuer has reclassified its 04/15/2026 distribution. $0.20 of the", "$0.62 paid per share is return of capital.",
  ] });

  month("2026-07", (m) => {
    m.buy(8, "2026-07-09", "NRWK", 200, 1_990);
    m.line(14, "CANCEL BOUGHT 600 DRAY @ 53.04 TRADED 05/20", 600 * 5_304);
    m.line(14, "CORRECTED BOUGHT 600 DRAY @ 52.64 TRADED 05/20", -600 * 5_264);
    lots.find((l) => l.symbol === "DRAY")!.cost_cents -= 600 * 40;
    book({ "1100": 600 * 40, "1200": -600 * 40 });
    m.dividend(16, "HLMS", 44);
    m.dividend(22, "NRWK", 35, true);
    m.payables(23, "WIRE SENT LOWELL SURVEYORS", -1_216_040, "2000", "AP payment batch 0723");
    m.interest(40_318);
  }, { openCents: 0 });

  month("2026-08", (m) => {
    m.sell(11, "2026-08-12", "NRWK", 1_250, 2_035);
    m.sell(18, "2026-08-19", "KMBR", 700, 2_610);
    m.dividend(24, "NRWK", 35, true);
    m.sell(25, "2026-08-26", "PELL", 400, 12_560);
    m.dividend(27, "DRAY", 26);
    m.interest(45_690);
  }, { openCents: 0 });
  return { opening, months };
}

export const CHAIN = simulate();

/** The files for one month, built from the agent's own books so far. */
export function chainFiles(i: number, books: Balances, lots: ChainLot[], lastWorkpaper: string | null): CloseFile[] {
  const m = CHAIN.months[i]!;
  const dc = (c: number) => [c > 0 ? plain(c) : "", c < 0 ? plain(-c) : ""].join(",");
  return [
    m.statement,
    { name: `general-ledger-${m.period}.csv`, pages: [["date,account,debit,credit,memo", ...CHAIN_CHART.map((a) => `${m.period}-01,${a.code},${dc(books[a.code] ?? 0)},Balance at start of month`), ...m.posted.map((p) => [p.date, p.account, dc(p.cents), p.memo].join(","))].join("\n")] },
    { name: "lot-ledger.csv", pages: [["lot_id,symbol,acquired,shares,total_cost", ...lots.map((l) => [l.lot_id, l.symbol, l.acquired, l.shares, plain(l.cost_cents)].join(","))].join("\n")] },
    ...(lastWorkpaper ? [{ name: "last-month-workpaper.txt", pages: [lastWorkpaper] }] : []),
    ...(m.mail ? [m.mail] : []),
  ];
}
