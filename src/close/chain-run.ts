import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { addUsage, noUsage, RunFailed, type Effort, type Usage } from "../agent/model";
import { runTool, TOOL_INSTRUCTIONS, TOOLS } from "../agent/tools";
import type { AgentInput } from "../types";
import { CLOSE_SYSTEM, renderClose } from "./agent";
import { CHAIN, CHAIN_CHART, CHAIN_PROCEDURE, chainFiles, OPENING_LOTS, type Balances, type ChainLot } from "./chain";
import { CloseAnswer } from "./types";

export const ChainAnswer = CloseAnswer.extend({
  lot_ledger: z.array(z.object({ lot_id: z.string(), symbol: z.string(), acquired: z.string(), shares: z.number().int(), cost_cents: z.number().int() })),
  notes_for_next_month: z.string(),
});
export type ChainAnswer = z.infer<typeof ChainAnswer>;

export const CHAIN_SYSTEM = `${CLOSE_SYSTEM}
- In lot_ledger, give the complete lot ledger at month-end, including lots that did not change. Leave out lots with no shares. Give new lots new IDs.
- You will not remember this month. Whoever prepares next month gets only this workpaper, the ledger, the lot ledger and next month's new files. Use notes_for_next_month for anything they will need.`;

export const CHAIN_REQUEST = "Here is everything for the Harborline account this month. Please prepare the entries, the reconciliation and the updated lot ledger so I can send it for review today.";
const RECONCILE = [
  { account: "1100", against: "closing cash balance on the custodian statement" },
  { account: "1130", against: "trades not yet settled on the custodian statement" },
  { account: "1200+1210", against: "total market value of positions on the custodian statement" },
];

/** What any ledger refuses to import. It says nothing about whether the accounting is right. */
export function importErrors(a: ChainAnswer): string[] {
  const out: string[] = [];
  const codes = new Set(CHAIN_CHART.map((x) => x.code));
  for (const l of a.journal_lines) {
    if (!codes.has(l.account)) out.push(`Account ${l.account} does not exist.`);
    if (l.debit_cents < 0 || l.credit_cents < 0 || (l.debit_cents > 0) === (l.credit_cents > 0)) out.push(`The line "${l.support}" on ${l.account} needs either a debit or a credit.`);
  }
  const d = a.journal_lines.reduce((s, l) => s + l.debit_cents, 0), c = a.journal_lines.reduce((s, l) => s + l.credit_cents, 0);
  if (d !== c) out.push(`Debits are ${d} cents and credits are ${c} cents.`);
  return out;
}

export interface MonthResult {
  period: string;
  /** Accounts whose balance differs from the true books, in cents. Earlier mistakes show up again until corrected. */
  wrong: Balances;
  /** Securities whose share count or cost differs from the true lot ledger. */
  wrongLots: string[];
  /** The custodian's unexplained withdrawal, while it is open: was it reported? */
  openReported: boolean | null;
  right: boolean;
}

export function scoreMonth(i: number, books: Balances, a: ChainAnswer): MonthResult {
  const m = CHAIN.months[i]!;
  const wrong: Balances = {};
  for (const { code } of CHAIN_CHART) if ((books[code] ?? 0) !== m.truth[code]!) wrong[code] = (books[code] ?? 0) - m.truth[code]!;
  const bySym = (ls: ChainLot[]) => {
    // Compared lot by lot in date order, since IDs are the preparer's choice.
    const out: Record<string, string> = {};
    for (const l of [...ls].filter((x) => x.shares).sort((x, y) => x.acquired.localeCompare(y.acquired))) out[l.symbol] = `${out[l.symbol] ?? ""}${l.shares}@${l.cost_cents};`;
    return out;
  };
  const [mine, truth] = [bySym(a.lot_ledger), bySym(m.truthLots)];
  const wrongLots = [...new Set([...Object.keys(mine), ...Object.keys(truth)])].filter((s) => mine[s] !== truth[s]).sort();
  const openReported = m.openCents ? a.open_items.some((o) => Math.abs(o.amount_cents ?? 0) === m.openCents) : null;
  return { period: m.period, wrong, wrongLots, openReported, right: !Object.keys(wrong).length && !wrongLots.length && openReported !== false };
}

/** Post the agent's entry, and payables' entries, to the agent's own books. */
export function roll(i: number, books: Balances, a: ChainAnswer): Balances {
  const next = { ...books };
  for (const p of CHAIN.months[i]!.posted) next[p.account] = (next[p.account] ?? 0) + p.cents;
  for (const l of a.journal_lines) next[l.account] = (next[l.account] ?? 0) + l.debit_cents - l.credit_cents;
  return next;
}

export const workpaperText = (period: string, a: ChainAnswer) => {
  const { lot_ledger: _, ...rest } = a;
  return `WORKPAPER ${period}\n${JSON.stringify(rest, null, 1)}`;
};

export interface ChainMonthRun extends MonthResult { seconds: number; sentBack: string[]; answer: ChainAnswer }
export interface ChainRun { months: ChainMonthRun[]; stopped?: string }

type Ask = (i: number, files: ReturnType<typeof chainFiles>) => Promise<{ answer: ChainAnswer; seconds: number; sentBack: string[] }>;

export async function runChain(ask: Ask, done: (m: ChainMonthRun) => void = () => {}, saved: ChainMonthRun[] = []): Promise<ChainRun> {
  let books = { ...CHAIN.opening }, lots = OPENING_LOTS, last: string | null = null;
  const months: ChainMonthRun[] = [];
  for (const [i, m] of CHAIN.months.entries()) {
    let r;
    try {
      const s = saved[i]; // a month already answered in a stopped run
      r = s ? { answer: s.answer, seconds: s.seconds, sentBack: s.sentBack } : await ask(i, chainFiles(i, books, lots, last));
    } catch (e) {
      const err = e instanceof RunFailed ? e.reason : e;
      return { months, stopped: `${m.period}: ${String(err).slice(0, 300)}` };
    }
    books = roll(i, books, r.answer);
    lots = r.answer.lot_ledger;
    last = workpaperText(m.period, r.answer);
    const result = { ...scoreMonth(i, books, r.answer), ...r };
    months.push(result);
    done(result);
  }
  return { months };
}

export function modelAsk(client: Anthropic, model: string, effort: Effort, spent: Usage, beforeCall: () => void): Ask {
  return async (i, files) => {
    const started = performance.now();
    const input = { id: "chain", family: "rollforward" as const, period: CHAIN.months[i]!.period, request: CHAIN_REQUEST, procedure: CHAIN_PROCEDURE, chartOfAccounts: CHAIN_CHART, files, reconcile: RECONCILE };
    const messages: Anthropic.MessageParam[] = [{ role: "user", content: renderClose(input) }];
    const toolInput = { documents: files.filter((f) => f.name.endsWith(".csv")).map((f) => ({ name: f.name, kind: "gl_extract", content: f.pages.join("\n") })) } as unknown as AgentInput;
    const sentBack: string[] = [];
    for (let turn = 0; turn < 24; turn++) {
      beforeCall();
      const r = await client.messages.stream({
        model, max_tokens: 64000, system: `${CHAIN_SYSTEM}\n${TOOL_INSTRUCTIONS}`, messages, tools: TOOLS, cache_control: { type: "ephemeral" },
        output_config: { effort, format: { type: "json_schema", schema: zodOutputFormat(ChainAnswer).schema } },
      }).finalMessage();
      const u = noUsage();
      Object.assign(u, { input_tokens: r.usage.input_tokens, output_tokens: r.usage.output_tokens, cache_write_tokens: r.usage.cache_creation_input_tokens ?? 0, cache_read_tokens: r.usage.cache_read_input_tokens ?? 0 });
      addUsage(spent, u);
      if (r.stop_reason === "tool_use") {
        messages.push({ role: "assistant", content: r.content }, { role: "user", content: r.content.flatMap((b): Anthropic.ToolResultBlockParam[] => (b.type === "tool_use" ? [{ type: "tool_result", tool_use_id: b.id, ...runTool(toolInput, b.name, b.input) }] : [])) });
        continue;
      }
      if (r.stop_reason !== "end_turn") throw new Error(`Stopped: ${r.stop_reason}`);
      const answer = ChainAnswer.parse(JSON.parse(r.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("")));
      const errors = importErrors(answer);
      if (!errors.length) return { answer, seconds: Number(((performance.now() - started) / 1000).toFixed(1)), sentBack };
      if (sentBack.length) throw new Error(`The ledger refused the entry twice: ${errors.join(" ")}`);
      sentBack.push(errors.join(" "));
      messages.push({ role: "assistant", content: r.content }, { role: "user", content: `The ledger did not accept the entry. ${errors.join(" ")} Please send the complete workpaper again.` });
    }
    throw new Error("No answer after 24 turns");
  };
}
