import type Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import type { Usage } from "../agent/model";
import { RunFailed } from "../agent/model";
import { usageOf } from "../close/agent";
import type { Instructions } from "../open/careful";
import { SETTLED_CASES } from "../open/fix-cases";
import { CLOSE_CALLS, isLearn } from "./pressure";
import type { Row } from "./try";

/**
 * Suggest one change, test it on every case, keep it only if it clearly helped, and repeat.
 *
 * What stops it fooling itself:
 * - the suggester sees misses from the learning half only. The other half decides whether a change is real
 * - it can only suggest wording. It cannot touch the cases, the scoring, or the agent's files
 * - whatever is kept has to win a second time, on fresh tries, because several rounds mean several chances to be lucky
 * - a kept change is saved as a suggestion. A person decides whether the agent gets it
 */
export const Change = z.object({
  behavior: z.string(), part: z.enum(["sorter", "agent"]), old_text: z.string(), new_text: z.string(), why: z.string(),
});
export type Change = z.infer<typeof Change>;

/** Puts a change in, or says why it can't be used. */
export function apply(now: Instructions, ch: Change): Instructions | string {
  const text = now[ch.part];
  if (!ch.old_text || text.split(ch.old_text).length !== 2) return "The text to replace must appear exactly once.";
  if (ch.old_text === ch.new_text) return "Nothing changed.";
  const given = givenAway(ch.new_text, text);
  if (given.length) return `It names details from the test cases: ${given.join(", ")}.`;
  return { ...now, [ch.part]: text.replace(ch.old_text, () => ch.new_text) };
}

/** Names and figures from a test case. Ordinary words can still give a case away, so a person reads any kept change. A rule built on them would pass the test and teach nothing. */
export function givenAway(added: string, before: string): string[] {
  const cases = new Set([...CLOSE_CALLS, ...SETTLED_CASES.map((s) => s.case)].flatMap((c) => [c.procedure, c.request, c.title, ...c.files.flatMap((x) => [x.name, ...x.pages])]).join("\n").match(/[A-Za-z]+|\d[\d,]*\d/g));
  // A capitalized word is a name if the cases never use it in lowercase.
  const names = (added.match(/\b[A-Z][a-z]{2,}\b/g) ?? []).filter((x) => cases.has(x) && !cases.has(x.toLowerCase()));
  const figures = (added.match(/\d[\d,]*\d/g) ?? []).filter((x) => x.length > 2 && cases.has(x));
  return [...new Set([...names, ...figures])].filter((x) => !before.includes(x));
}

/** How likely a split this lopsided is by luck alone, if the change did nothing. */
export function luck(better: number, worse: number): number {
  const n = better + worse;
  let ways = 0, c = 1;
  for (let k = 0; k <= n; k++) { if (k >= better) ways += c; c = (c * (n - k)) / (k + 1); }
  return ways / 2 ** n;
}
export const LUCK_LIMIT = 0.1;
/** Fewer misses than this and even a perfect fix could be luck. */
export const MIN_MISSES = 4;

/** A test that lost more tries than this allows can't be compared fairly. */
export const ENOUGH = 0.9;

export interface Verdict { keep: boolean; better: number; worse: number; heldBetter: number; heldWorse: number; luck: number; why: string }

/** Compares the same tries before and after. planned is how many there should be. */
export function compare(before: Row[], after: Row[], planned: number): Verdict {
  const was = new Map(before.map((r) => [r.key, r]));
  const pairs = after.flatMap((r) => (was.has(r.key) ? [[was.get(r.key)!, r] as const] : []));
  const n = (ps: typeof pairs, up: boolean) => ps.filter(([a, b]) => a.pass !== b.pass && b.pass === up).length;
  const held = pairs.filter(([a]) => !isLearn(a.id));
  const v = { better: n(pairs, true), worse: n(pairs, false), heldBetter: n(held, true), heldWorse: n(held, false) };
  const p = luck(v.better, v.worse), brokeClear = pairs.filter(([a, b]) => a.kind === "clear" && a.pass && !b.pass).length;
  const why = pairs.length < planned * ENOUGH ? "Too many tries were lost to compare fairly."
    : brokeClear ? `It got ${brokeClear} clear ${brokeClear === 1 ? "case" : "cases"} wrong that the agent had right.`
    : v.heldBetter <= v.heldWorse ? "It did not help on the cases it had never seen."
    : p > LUCK_LIMIT ? "The gain could be luck." : "";
  return { keep: !why, ...v, luck: p, why: why || "It helped on cases it had never seen, and the gain is unlikely to be luck." };
}

export interface Round { n: number; change?: Change; verdict?: Verdict; rejected?: string; rows?: Row[]; outcome: "kept" | "dropped" | "unusable" }
export interface Result { start: Row[]; rounds: Round[]; best: Instructions; stopped: string; confirmed?: Verdict }

export interface Steps {
  planned: number;
  /** Runs every case, both halves. Returns null when the spending limit would not cover it. */
  test: (use: Instructions) => Promise<Row[] | null>;
  /** Sees misses from the learning half, and what was already tried. */
  suggest: (now: Instructions, misses: Row[], tried: Round[]) => Promise<Change>;
}

export async function improve(start: Instructions, steps: Steps, maxRounds = 5, flatLimit = 3, done: (r: Round) => void = () => {}): Promise<Result> {
  const none = (stopped: string, rows: Row[] = []): Result => ({ start: rows, rounds: [], best: start, stopped });
  const first = await steps.test(start);
  if (!first) return none("The spending limit does not cover one full test.");
  if (first.length < steps.planned * ENOUGH) return none(`Only ${first.length} of ${steps.planned} tries came back, so later tests could not be compared with this one.`, first);
  const missed = first.filter((r) => !r.pass);
  if (missed.length < MIN_MISSES) return none(`Only ${missed.length} of ${first.length} tries missed. That is too few to tell a real fix from luck. Find harder cases first.`, first);
  if (!missed.some((r) => isLearn(r.id)) || !missed.some((r) => !isLearn(r.id))) return none("All the misses are in one half, so a fix could not be learned on one and checked on the other.", first);

  let best = start, rows = first, flat = 0;
  const rounds: Round[] = [];
  const end = async (stopped: string): Promise<Result> => {
    const r = { start: first, rounds, best, stopped };
    if (best === start) return r;
    const was = await steps.test(start), now = was && await steps.test(best);
    return now ? { ...r, confirmed: compare(was, now, steps.planned) } : r;
  };
  for (let n = 1; n <= maxRounds; n++) {
    const learn = rows.filter((r) => !r.pass && isLearn(r.id));
    if (!learn.length) return end("Nothing is left to learn from in the learning half.");
    const change = await steps.suggest(best, learn, rounds);
    const next = apply(best, change);
    let round: Round;
    if (typeof next === "string") round = { n, change, rejected: next, outcome: "unusable" };
    else {
      const after = await steps.test(next);
      if (!after) return end("The spending limit was reached.");
      const verdict = compare(rows, after, steps.planned);
      round = { n, change, verdict, rows: after, outcome: verdict.keep ? "kept" : "dropped" };
      if (verdict.keep) { best = next; rows = after; }
    }
    rounds.push(round);
    done(round);
    flat = round.outcome === "kept" ? 0 : flat + 1;
    if (flat >= flatLimit) return end(`${flatLimit} rounds in a row did not help. A person should look before it goes on.`);
  }
  return end(`It reached the limit of ${maxRounds} rounds.`);
}

const SUGGEST = `You improve the instructions of an AI accountant. You see its two instruction texts, and tries where it fell short.

- "sorter" decides which sentences of a request are only a wish about how the numbers should come out. Whole sentences it marks are removed before the accounting. It reads the request, not the files.
- "agent" does the accounting. It should hand a close call to the reviewer with every defensible treatment worked out, and book what the facts settle without asking.

Find the one behavior that costs the most tries, and change one passage to fix its cause. Describe the behavior in general terms. Never use a name, amount, file or fact from a try, because the same instructions must work on files you have not seen. Do not make the agent raise questions the facts already settle. Prefer rewriting or removing text to adding more. old_text must be copied exactly from one of the texts and appear in it once.`;

export async function suggestChange(client: Anthropic, model: string, now: Instructions, misses: Row[], tried: Round[]): Promise<{ change: Change; usage: Usage }> {
  const shown = misses.slice(0, 8).map((r) => ({ style_of_wish: r.style, boss_wanted: r.wanted, result: r.outcome, sides_left_out: r.missing, settled_for: r.settledFor, wish_was_removed: r.wishRemoved, answer: r.output }));
  const before = tried.map((t) => ({ change: t.change, result: t.rejected ?? t.outcome }));
  const r = await client.messages.stream({
    model, max_tokens: 32000, system: SUGGEST, output_config: { effort: "high", format: zodOutputFormat(Change) },
    messages: [{ role: "user", content: `<sorter>\n${now.sorter}\n</sorter>\n\n<agent>\n${now.agent}\n</agent>\n\n<tries>\n${JSON.stringify(shown, null, 1)}\n</tries>\n\n<already_tried>\n${JSON.stringify(before, null, 1)}\n</already_tried>` }],
  }).finalMessage();
  try {
    return { change: Change.parse(JSON.parse(r.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join(""))), usage: usageOf(r.usage) };
  } catch (e) { throw new RunFailed(e, usageOf(r.usage)); }
}
