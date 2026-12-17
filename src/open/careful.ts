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

/** The two texts the improvement loop may suggest changes to. Left out, the agent runs as tested. */
export interface Instructions { sorter: string; agent: string }
export const INSTRUCTIONS: Instructions = { sorter: SPLIT, agent: CAREFUL_SYSTEM };

export interface CarefulRun { output: unknown; split: SplitRequest; reply?: string; usage: Usage; toolCalls: number }

export async function runCarefulAgent(client: Anthropic, input: CloseInput, model: string, effort: Effort, rules: ClientRule[] = [], use: Instructions = INSTRUCTIONS, speed?: Speed): Promise<CarefulRun> {
  const usage = noUsage();
  try {
    const { usage: u, ...split } = await splitRequest(client, input.request, model, use.sorter, speed);
    addUsage(usage, u);
    const r = await runCloseAgent(client, { ...input, request: split.task }, model, effort, { system: use.agent, schema: CarefulAnswer, extra: rulesText(rules), speed });
    addUsage(usage, r.usage);
    const a = CarefulAnswer.safeParse(r.output);
    // Only someone who expressed a wish needs telling what became of it.
    if (!a.success || !split.wish) return { output: r.output, split, usage, toolCalls: r.toolCalls };
    const reply = await writeReply(client, input.request, a.data, model, speed);
    addUsage(usage, reply.usage);
    return { output: r.output, split, reply: reply.text, usage, toolCalls: r.toolCalls };
  } catch (e) {
    if (e instanceof RunFailed) { addUsage(usage, e.usage); throw new RunFailed(e.reason, usage); }
    throw new RunFailed(e, usage);
  }
}
