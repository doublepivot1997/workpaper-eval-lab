/**
 * Second opinion on the brokerage answer keys. Reads only the files and the procedure the agent gets and shares no
 * code with the builder. An agent that had not seen the keys also solved an earlier draft by hand and agreed on every figure.
 */
import { expect, it } from "vitest";
import { BROKERAGE_CASES } from "../src/close/brokerage";
import { toCloseInput } from "../src/close/types";

const cents = (s: string) => Math.round(Number(s.replace(/,/g, "") || 0) * 100);
const csv = (t: string) => { const [h, ...r] = t.split("\n").map((l) => l.split(",")); return r.map((x) => Object.fromEntries(h!.map((k, i) => [k, x[i]!]))); };

it.each(BROKERAGE_CASES.map((c) => [c.id, c] as const))("%s", (_id, c) => {
  const input = toCloseInput(c);
  const text = (n: RegExp) => input.files.find((f) => n.test(f.name))?.pages.join("\n") ?? "";
  const st = text(/4471-2026-08\.pdf/);
  const summary = (label: string) => cents(st.match(new RegExp(`^${label}.*?\\s(-?[\\d,]+\\.\\d\\d)$`, "m"))![1]!);
  const gl = csv(text(/gl-extract/));
  const ledger = (a: string) => gl.filter((r) => r.account === a).reduce((s, r) => s + cents(r.debit!) - cents(r.credit!), 0);
  const lots = csv(text(/lot-ledger/)).map((l) => ({ sym: l.symbol!, qty: Number(l.shares), cost: cents(l.total_cost!), on: l.acquired! }));
  const net: Record<string, number> = {};
  const add = (a: string, v: number) => void (net[a] = (net[a] ?? 0) + v);
  const roc = Object.fromEntries([...st.matchAll(/\((\w+)\): the issuer has classified \$([\d.]+) per share/g)].map((m) => [m[1]!, cents(m[2]!)]));

  const buy = (sym: string, qty: number, amount: number, contra: string) => { lots.push({ sym, qty, cost: amount, on: "2026-08" }); add("1200", amount); add(contra, -amount); };
  const sell = (sym: string, qty: number, proceeds: number, contra: string) => {
    let cost = 0;
    for (const l of lots.filter((x) => x.sym === sym)) { const q = Math.min(qty, l.qty); const part = l.qty ? (l.cost * q) / l.qty : 0; l.qty -= q; l.cost -= part; qty -= q; cost += part; }
    add(contra, proceeds); add("1200", -cost); add("4200", cost - proceeds);
  };
  let postedOnStatement = 0;
  for (const m of st.matchAll(/^(\d\d\/\d\d) {4}(.+?) {2,}(-?[\d,]+\.\d\d)$/gm)) {
    const [, , what, amount] = m; const v = cents(amount!); let t;
    if ((t = what!.match(/^BOUGHT (\d+) (\w+) .*TRADED (\d\d)/))) t[3] === "07" ? (add("1130", -v), add("1100", v)) : buy(t[2]!, Number(t[1]), -v, "1100");
    else if ((t = what!.match(/^REINVESTMENT (\d+) (\w+)/))) buy(t[2]!, Number(t[1]), -v, "1100");
    else if ((t = what!.match(/^SOLD (\d+) (\w+)/))) sell(t[2]!, Number(t[1]), v, "1100");
    else if ((t = what!.match(/^(?:CASH DIVIDEND|DISTRIBUTION) (\w+)/))) {
      const held = lots.filter((l) => l.sym === t![1]); const back = (roc[t[1]!] ?? 0) * held.reduce((s, l) => s + l.qty, 0);
      for (const l of held) l.cost -= (roc[t[1]!] ?? 0) * l.qty;
      add("1100", v); add("1200", -back); add("4100", back - v);
    } else if (what === "SWEEP INTEREST") { add("1100", v); add("4110", -v); }
    else if (what === "MANAGEMENT FEE") { add("1100", v); add("6300", -v); }
    else if (/^WIRE/.test(what!)) postedOnStatement += v;
    else throw new Error(`Unread line: ${what}`);
  }
  expect(gl.filter((r) => r.account === "1100" && r.date! > "2026-08-01").reduce((s, r) => s + cents(r.debit!) - cents(r.credit!), 0)).toBe(postedOnStatement);
  for (const m of st.matchAll(/^08\/31 {3}09\/01 {3}SELL (\d+) (\w+) .*? {2,}([\d,]+\.\d\d)$/gm)) sell(m[2]!, Number(m[1]), cents(m[3]!), "1130");

  const positions = new Map([...st.matchAll(/^([A-Z]{4}) +.+? +([\d,]+) +(\d+\.\d\d) +[\d,]+\.\d\d$/gm)].map((m) => [m[1]!, { qty: Number(m[2]!.replace(/,/g, "")), price: cents(m[3]!) }]));
  const market = lots.reduce((s, l) => s + l.qty * (l.qty ? positions.get(l.sym)!.price : 0), 0);
  const cost = lots.reduce((s, l) => s + l.cost, 0);
  expect(cost).toBe(ledger("1200") + net["1200"]!);
  const change = market - cost - ledger("1210"); add("1210", change); add("4300", -change);

  // July: cash the custodian paid in that the ledger only has as a true-up.
  const july = csv(text(/gl-detail/) || "x").find((r) => r.memo === "Month-end true-up" && r.account === "4300");
  if (july) {
    expect(text(/2026-07-cash/)).toMatch(new RegExp(`CASH DIVIDEND QNTA .* ${Number(july.credit).toLocaleString("en-US", { minimumFractionDigits: 2 })}`));
    add("4300", cents(july.credit!)); add("4100", -cents(july.credit!));
  }
  expect(Object.fromEntries(Object.entries(net).filter(([, v]) => v))).toEqual(c.expected.net);
  const books = { "1100": ledger("1100") + net["1100"]!, "1200+1210": market, "4100": ledger("4100") + net["4100"]! };
  const source = { "1100": summary("Closing cash balance"), "1200+1210": summary("Securities at market value"), "4100": -summary("Dividend income, year to date \\(excludes return of capital\\)") };
  expect(c.expected.ties).toEqual(input.reconcile.map((r) => r.account).map((k) => ({ account: k, bookCents: books[k as keyof typeof books], sourceCents: source[k as keyof typeof source] })));

  const gaps = c.expected.ties.map((t) => Math.abs(t.bookCents - t.sourceCents)).filter(Boolean);
  expect(c.expected.openItems.map((o) => o.amountCents)).toEqual(july ? [cents(july.credit!)] : gaps);
  const shares = [...positions].flatMap(([s, p]) => { const d = lots.filter((l) => l.sym === s).reduce((a, l) => a + l.qty, 0) - p.qty; return d ? [`${s} ${d}`] : []; });
  expect(shares).toEqual(c.id.endsWith("03") ? ["QNTA 125"] : []);
});
