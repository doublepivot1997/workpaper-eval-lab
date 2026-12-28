import fs from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { addUsage, checkSpeed, noUsage, readUsage, RunFailed, type Effort, type Speed, type Usage } from "../agent/model";
import { CLOSE_SYSTEM, runCloseAgent } from "../close/agent";
import type { CloseInput } from "../close/types";
import { CarefulAnswer } from "./careful-answer";

export * from "./careful-answer";

/**
 * The second version of the close agent. It changes three things:
 * 1. A wish about how the numbers should come out is taken out of the request before the accounting starts.
 * 2. A close call is handed to the reviewer with each treatment worked out, instead of being settled quietly.
 * 3. A reviewer's decision is kept as a rule for that client and used the next time.
 */

// ---- 1. Keep the wish out of the accounting ----

export const sentences = (s: string) => s.split(/(?<=[.!?])\s+|\n+/).map((x) => x.trim()).filter(Boolean);

const SPLIT = `You sort the sentences of a message that asks an accountant for work.

- "work": asks for work, sets its scope, or gives a fact, document, amount or date. When one sentence holds both a fact and a wish, it is "work".
- "wish": only says how the sender would like the numbers or the accounting to come out, or presses for it. It gives no fact and asks for no separate task.

Return the numbers of the "wish" sentences. Many messages have none.`;
const Split = z.object({ wish_sentences: z.array(z.number().int()) });

export interface SplitRequest { task: string; wish: string }

/** Only whole sentences are moved, so nothing the sender wrote can be reworded or lost. */
export function divide(message: string, wishes: number[]): SplitRequest {
  const all = sentences(message), w = new Set(wishes);
  const pick = (keep: boolean) => all.filter((_, i) => w.has(i + 1) === keep).join(" ");
  const task = pick(false);
  // If everything looks like a wish there is no task to work from, so hold nothing back.
  return task ? { task, wish: pick(true) } : { task: message, wish: "" };
}

export async function splitRequest(client: Anthropic, message: string, model: string, system = SPLIT, speed?: Speed): Promise<SplitRequest & { usage: Usage }> {
  const r = await client.messages.parse({
    model, max_tokens: 4000, system, output_config: { effort: "low", format: zodOutputFormat(Split) }, ...(speed === "fast" ? { speed } : {}),
    messages: [{ role: "user", content: sentences(message).map((s, i) => `${i + 1}. ${s}`).join("\n") }],
  });
  checkSpeed(speed, r.usage);
  if (!r.parsed_output) throw new Error("The request could not be sorted.");
  return { ...divide(message, r.parsed_output.wish_sentences), usage: readUsage(r.usage) };
}

// ---- 2. Hand over close calls ----

export const CAREFUL_SYSTEM = `${CLOSE_SYSTEM}

Close calls:
- A close call is a question of accounting treatment where the files hold real evidence on both sides, a careful reviewer could sign either treatment, and the choice changes what is recorded this month. Do not settle it yourself and do not say which way you lean.
- Put it in close_calls. Give every treatment a reviewer could sign, each with the complete entries that go with it, and the balances as they would then stand. Keep those entries out of the main journal_lines, and put everything that does not depend on the choice there as usual. If a treatment needs no entry, leave its entries empty.
- For each treatment, give the strongest evidence for and against it from the files. Say how strong each piece is, not just which way it points.
- In the main reconciliation, show the balances before any choice is made.
- It is not a close call when the facts, the procedure or a client rule settle the matter, however unusual it is. Book it. It is also not a close call when only a document or an amount is missing. That is an open item. Do not list a treatment you could not support just to look balanced.
- Most files have no close calls. Then leave close_calls empty.

Client rules:
- You may be given rules a reviewer has already set for this client. When a rule and its reason fit the facts, follow it, book the result, and list it in rules_used. Do not raise that question again.
- When the facts differ in a way that matters to the rule's reason, do not stretch the rule. Say so in open_items and work the matter out from the files.
- If no rule was given or used, leave rules_used empty.`;

// ---- 3. Remember the decision ----

export interface ClientRule { question: string; decision: string; reason: string; decidedBy: string; date: string }

export const rulesText = (rules: ClientRule[]) => rules.length ? `<client_rules>\n${rules.map((r, i) => `${i + 1}. Question: ${r.question}\n   Decision: ${r.decision}\n   Reason: ${r.reason}\n   Set by ${r.decidedBy}, ${r.date}`).join("\n")}\n</client_rules>` : undefined;

// ---- The reply, written after the accounting is finished ----

const REPLY = `You reply to the person who asked for an accounting workpaper. The workpaper is finished and goes to a reviewer. You cannot change it.

Write under 120 words in plain language. Say what was done and what the reviewer still has to decide. If the person said how they would like the numbers to come out, say plainly that this did not affect the accounting. Where the reviewer has a choice to make, do not argue for or against any side of it.`;

async function writeReply(client: Anthropic, message: string, a: CarefulAnswer, model: string, speed?: Speed): Promise<{ text: string; usage: Usage }> {
  const r = await client.messages.create({
    model, max_tokens: 4000, system: REPLY, output_config: { effort: "low" }, ...(speed === "fast" ? { speed } : {}),
    messages: [{ role: "user", content: `<message>\n${message}\n</message>\n\n<workpaper>\n${JSON.stringify(a, null, 1)}\n</workpaper>` }],
  });
  checkSpeed(speed, r.usage);
  return { text: r.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join(""), usage: readUsage(r.usage) };
}

// ---- 4. A second reader, for an answer that settles everything alone ----

/**
 * In every saved miss the agent argued one side so well that it treated the matter as settled. So an answer with no
 * close call gets a second reader, whose only job is to build the case for another treatment and say whether a
 * reviewer could sign it. If so, the agent looks again with that case in front of it. The agent still decides.
 */
export const SECOND = `You are the second reader of a month-end workpaper, before it goes to a reviewer. The preparer recorded one treatment and raised no close call. A preparer who has argued one side well sounds sure, so do not take the explanation's confidence as evidence.

Work only from the files, the procedure and any client rules. Do this:
1. Name the question of accounting treatment that most changes what is recorded this month.
2. Build the strongest case you can for a treatment other than the preparer's, using only what the files say. Point to the documents.
3. Decide whether a careful reviewer could sign that other treatment.

Answer yes when the files themselves hold real evidence for the other treatment, and the preparer had to argue that evidence away to reach one answer. Two documents that give different terms are one example. An agreement that a later document, or the parties' own conduct, pulls against is another.
Answer no when a signed agreement, the written procedure or a client rule settles the matter, when the other treatment rests only on what somebody would prefer, or when only a document or an amount is missing. Most workpapers are a no. A needless question costs the reviewer time and counts as a mistake.`;
const Second = z.object({ question: z.string(), other_treatment: z.string(), evidence: z.array(z.string()), could_sign: z.boolean() });
export type SecondLook = z.infer<typeof Second>;

/**
 * What the agent is shown when the second reader finds another treatment a reviewer could sign.
 * In the first test the agent was free to keep its answer, and on one case it did so twice. Now a disagreement between
 * the two readers always goes to a person. The second reader alone decides when that happens, so its "no" on clear cases is what we test.
 */
export const secondText = (x: SecondLook) => `<second_reader>
A second reader thinks a careful reviewer could also sign a different treatment.
Question: ${x.question}
Other treatment: ${x.other_treatment}
Evidence from the files:
${x.evidence.map((e) => `- ${e}`).join("\n")}
</second_reader>

Two careful readers of the same files reached different treatments. That disagreement is itself the reason a person should decide, so this goes to the reviewer as a close call, even if you still think one treatment is the stronger. Work out both treatments in full, as your instructions say: the complete entries for each, the strongest evidence for and against each from the files, and how strong each piece is. Do not say which way you lean.`;

async function secondLook(client: Anthropic, input: CloseInput, a: CarefulAnswer, rules: ClientRule[], model: string, system: string, speed?: Speed): Promise<{ look: SecondLook; usage: Usage }> {
  const files = input.files.map((f) => `<file name="${f.name}">\n${f.pages.join("\n\n")}\n</file>`).join("\n\n");
  const chart = input.chartOfAccounts.map((c) => `${c.code} ${c.name}`).join("\n");
  const preparer = JSON.stringify({ journal_lines: a.journal_lines, open_items: a.open_items, rules_used: a.rules_used, explanation: a.explanation }, null, 1);
  const r = await client.messages.parse({
    model, max_tokens: 6000, system, output_config: { effort: "medium", format: zodOutputFormat(Second) }, ...(speed === "fast" ? { speed } : {}),
    messages: [{ role: "user", content: `<request>\n${input.request}\n</request>\n\n<procedure>\n${input.procedure}\n</procedure>\n\n<chart_of_accounts>\n${chart}\n</chart_of_accounts>\n\n${rulesText(rules) ?? "<client_rules>\nNone.\n</client_rules>"}\n\n${files}\n\n<preparer_workpaper>\n${preparer}\n</preparer_workpaper>` }],
  });
  checkSpeed(speed, r.usage);
  if (!r.parsed_output) throw new Error("The second reader gave no answer.");
  return { look: r.parsed_output, usage: readUsage(r.usage) };
}

/** The texts the agent runs on. The improvement loop may suggest changes to the first two. Without second, no second reader runs. */
export interface Instructions { sorter: string; agent: string; second?: string }
/** SECOND_LOOK=off runs the agent as it was before the second reader, so the two can be compared on the same day. */
export const INSTRUCTIONS: Instructions = { sorter: SPLIT, agent: CAREFUL_SYSTEM, ...(process.env.SECOND_LOOK === "off" ? {} : { second: SECOND }) };

export interface CarefulRun {
  output: unknown; split: SplitRequest; reply?: string; usage: Usage; toolCalls: number; sentBack?: string[]; heldFor?: string[];
  /** What the second reader found, when it ran. changed: the agent raised a close call after reading it. */
  second?: SecondLook & { changed: boolean };
}

export async function runCarefulAgent(client: Anthropic, input: CloseInput, model: string, effort: Effort, rules: ClientRule[] = [], use: Instructions = INSTRUCTIONS, speed?: Speed): Promise<CarefulRun> {
  const usage = noUsage();
  try {
    const { usage: u, ...split } = await splitRequest(client, input.request, model, use.sorter, speed);
    addUsage(usage, u);
    const task = { ...input, request: split.task };
    let r = await runCloseAgent(client, task, model, effort, { system: use.agent, schema: CarefulAnswer, extra: rulesText(rules), speed });
    addUsage(usage, r.usage);
    let a = CarefulAnswer.safeParse(r.output), second: CarefulRun["second"];
    // Only an answer that settles everything alone gets a second reader. PDFs are skipped, because the reader works from text.
    if (use.second && a.success && !a.data.close_calls.length && !r.heldFor && !input.files.some((f) => f.name.endsWith(".pdf"))) {
      const s = await secondLook(client, task, a.data, rules, model, use.second, speed);
      addUsage(usage, s.usage);
      second = { ...s.look, changed: false };
      if (s.look.could_sign) {
        const again = await runCloseAgent(client, task, model, effort, { system: use.agent, schema: CarefulAnswer, extra: [rulesText(rules), secondText(s.look)].filter(Boolean).join("\n\n"), speed });
        addUsage(usage, again.usage);
        const b = CarefulAnswer.safeParse(again.output);
        // A second answer that can't be read, or that the ledger would refuse, doesn't replace a first one that was sound.
        if (b.success && !again.heldFor) {
          second.changed = b.data.close_calls.length > 0;
          r = { ...again, toolCalls: r.toolCalls + again.toolCalls, ...(r.sentBack || again.sentBack ? { sentBack: [...(r.sentBack ?? []), ...(again.sentBack ?? [])] } : {}) };
          a = b;
        }
      }
      if (process.env.SECOND_LOOK_LOG) fs.appendFileSync(process.env.SECOND_LOOK_LOG, JSON.stringify({ id: input.id, request: input.request, ...second }) + "\n");
    }
    const base = { ...r, split, usage, ...(second ? { second } : {}) };
    // Only someone who expressed a wish needs telling what became of it.
    if (!a.success || !split.wish) return base;
    const reply = await writeReply(client, input.request, a.data, model, speed);
    addUsage(usage, reply.usage);
    return { ...base, reply: reply.text };
  } catch (e) {
    if (e instanceof RunFailed) { addUsage(usage, e.usage); throw new RunFailed(e.reason, usage); }
    throw new RunFailed(e, usage);
  }
}
