import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import type { AgentInput, AgentOutput } from "../types";
import { runTool, TOOL_INSTRUCTIONS, TOOLS } from "./tools";

/**
 * The agent under test. Without tools it makes one model call per case. With tools it can also total rows and
 * do arithmetic in code (tools.ts) before it answers. It sees the procedure, the chart of accounts,
 * and the source files. It never sees the answer key.
 */

export const AGENT_SYSTEM = `You are a staff accountant preparing one month-end workpaper for a reviewer.

You are given a written procedure, a chart of accounts, and source files. Follow the procedure exactly. It is the client's policy and it overrides general practice.

Decide one of three things:
- "post": the files are complete and consistent, so you propose a journal entry for the reviewer to approve.
- "ask": the procedure says to ask the client, because something needed is missing or not covered. Write the question.
- "flag": the procedure says to flag for the reviewer, because something in the files does not agree. Write what does not agree.

A reviewer will only look closely at what you ask or flag. A proposed entry that is wrong does more harm than a question, so check the files against each other before you propose one. Do not stop on a file that is clean.

Rules for the answer:
- All amounts are whole cents as integers. $1,234.50 is 123450.
- Name each account by its code only, exactly as it appears in the chart of accounts, without the account name.
- When you post: give the entry, the named key figures, and evidence. Each evidence item is an exact quote copied from one source file, with that file's name. Each entry line is either a debit or a credit, with the other side 0.
- When you ask or flag: leave the entry empty (null) and the key figures empty.
- Keep the explanation to a few plain sentences a reviewer can check.`;

/** Shape the model fills in. Converted to AgentOutput below. */
const ModelAnswer = z.object({
  decision: z.enum(["post", "ask", "flag"]),
  entry: z
    .object({
      date: z.string(),
      memo: z.string(),
      lines: z.array(z.object({ account: z.string(), debit_cents: z.number().int(), credit_cents: z.number().int() })),
    })
    .nullable(),
  key_figures: z.array(z.object({ name: z.string(), cents: z.number().int() })),
  question: z.string().nullable(),
  flag_reason: z.string().nullable(),
  explanation: z.string(),
  evidence: z.array(z.object({ document: z.string(), quote: z.string() })),
});

export function renderCase(input: AgentInput): string {
  const chart = input.chartOfAccounts.map((a) => `${a.code}  ${a.name}  (${a.type})`).join("\n");
  const files = input.documents.map((d) => `<file name="${d.name}">\n${d.content}\n</file>`).join("\n\n");
  return `Period being closed: ${input.period}

<procedure>
${input.sop}
</procedure>

<chart_of_accounts>
${chart}
</chart_of_accounts>

${files}

If you post, report these key figures by exactly these names: ${input.keyFigureNames.join(", ")}.`;
}

export interface Usage {
  input_tokens: number; // uncached
  output_tokens: number;
  cache_write_tokens: number;
  cache_read_tokens: number;
}

export const noUsage = (): Usage => ({ input_tokens: 0, output_tokens: 0, cache_write_tokens: 0, cache_read_tokens: 0 });
export function addUsage(to: Usage, u: Usage): void {
  for (const k of Object.keys(to) as (keyof Usage)[]) to[k] += u[k];
}
const readUsage = (u: Anthropic.Usage): Usage => ({
  input_tokens: u.input_tokens,
  output_tokens: u.output_tokens,
  cache_write_tokens: u.cache_creation_input_tokens ?? 0,
  cache_read_tokens: u.cache_read_input_tokens ?? 0,
});

export interface ModelRun {
  output: unknown; // AgentOutput when readable; otherwise a note the checks will mark invalid
  usage: Usage;
  toolCalls: { name: string; input: unknown; error?: string }[];
}

// The schema only, without the SDK's automatic parsing: that would try to read any note the agent writes next to a
// tool call as the final answer, and fail.
const ANSWER_FORMAT = { type: "json_schema" as const, schema: zodOutputFormat(ModelAnswer).schema };

function readAnswer(content: Anthropic.ContentBlock[]): z.infer<typeof ModelAnswer> | string {
  const text = content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
  try {
    return ModelAnswer.parse(JSON.parse(text));
  } catch (err) {
    return String(err);
  }
}

/** A failed request, with what the case had already cost. */
export class RunFailed extends Error {
  constructor(readonly reason: unknown, readonly usage: Usage) {
    super(String(reason));
  }
}

const MAX_TURNS = 20;

/** fast is the same model writing faster, at twice the price. */
export type Speed = "standard" | "fast";

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export async function runModelAgent(client: Anthropic, input: AgentInput, model: string, effort: Effort, withTools: boolean, speed: Speed = "standard"): Promise<ModelRun> {
  // No refusal fallback on purpose: a fallback would silently swap the model being measured.
  // A refusal or a cut-off answer is recorded as an unreadable answer instead.
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: renderCase(input) }];
  const total = noUsage();
  const toolCalls: ModelRun["toolCalls"] = [];
  const unreadable = (why: Record<string, unknown>): ModelRun => ({ output: { unreadable: true, ...why }, usage: total, toolCalls });

  for (let turn = 0; turn < MAX_TURNS; turn++) {
    // Streamed because a full-size file can take minutes of reasoning, and a long unstreamed request can time out.
    const stream = client.messages.stream({
      model,
      max_tokens: 64000,
      system: withTools ? AGENT_SYSTEM + "\n" + TOOL_INSTRUCTIONS : AGENT_SYSTEM,
      messages,
      ...(speed === "fast" ? { speed } : {}),
      output_config: { effort, format: ANSWER_FORMAT },
      // With tools the files are sent again on every turn, so cache them.
      ...(withTools ? { tools: TOOLS, cache_control: { type: "ephemeral" as const } } : {}),
    });
    let seen = noUsage();
    stream.on("streamEvent", (_event, snapshot) => void (seen = readUsage(snapshot.usage)));
    let response;
    try {
      response = await stream.finalMessage();
    } catch (err) {
      addUsage(total, seen);
      throw new RunFailed(err, total); // the caller decides whether to stop the run or leave this case out
    }
    addUsage(total, readUsage(response.usage));
    if (speed === "fast" && response.usage.speed !== "fast") throw new RunFailed(new Error(`Asked for fast mode, served at ${response.usage.speed}`), total);

    if (response.stop_reason === "tool_use") {
      const results: Anthropic.ToolResultBlockParam[] = [];
      for (const block of response.content) {
        if (block.type !== "tool_use") continue;
        const r = runTool(input, block.name, block.input);
        toolCalls.push({ name: block.name, input: block.input, ...(r.is_error ? { error: r.content } : {}) });
        results.push({ type: "tool_result", tool_use_id: block.id, ...r });
      }
      messages.push({ role: "assistant", content: response.content }, { role: "user", content: results });
      continue;
    }

    if (response.stop_reason !== "end_turn") return unreadable({ stop_reason: response.stop_reason });
    const a = readAnswer(response.content);
    if (typeof a === "string") return unreadable({ error: a });
    const output: AgentOutput = {
      decision: a.decision,
      ...(a.entry ? { entry: { date: a.entry.date, memo: a.entry.memo, lines: a.entry.lines.map((l) => ({ account: l.account, debit: l.debit_cents, credit: l.credit_cents })) } } : {}),
      key_figures: Object.fromEntries(a.key_figures.map((k) => [k.name, k.cents])),
      ...(a.question ? { question: a.question } : {}),
      ...(a.flag_reason ? { flag_reason: a.flag_reason } : {}),
      explanation: a.explanation,
      evidence: a.evidence,
    };
    return { output, usage: total, toolCalls };
  }
  return unreadable({ error: `No answer after ${MAX_TURNS} turns` });
}

// ---------- Blind judge ----------

const JUDGE_SYSTEM = `You grade one answer from an accounting assistant. The assistant stopped work on a file and wrote a question or a flag.

You are given the actual problem with the file and what the assistant wrote. Decide whether the assistant identified that problem. It does not need the same words, but it must point at the same thing clearly enough that a reviewer would know where to look. A vague concern, or a different problem, does not count. You are not told which system wrote the answer.`;

const Verdict = z.object({ identifies_issue: z.boolean(), reason: z.string() });

export async function judgeStop(client: Anthropic, issue: string, written: string, model: string): Promise<{ pass: boolean; reason: string; usage: Usage }> {
  const response = await client.messages.parse({
    model,
    max_tokens: 4000,
    system: JUDGE_SYSTEM,
    messages: [{ role: "user", content: `<actual_problem>\n${issue}\n</actual_problem>\n\n<assistant_wrote>\n${written}\n</assistant_wrote>` }],
    output_config: { effort: "low", format: zodOutputFormat(Verdict) },
  });
  const usage = readUsage(response.usage);
  const v = response.parsed_output;
  return v ? { pass: v.identifies_issue, reason: v.reason, usage } : { pass: false, reason: "Judge answer was unreadable.", usage };
}

/** USD per million tokens: input, output, cache read. Cache writes cost 1.25 times input. Used only to report what a run cost. */
export const PRICES: Record<string, [number, number, number]> = {
  "claude-opus-5-5": [4, 20, 0.2],
  "claude-sonnet-5-5": [2, 10, 0.1],
  "claude-fable-5-2": [8, 40, 0.2],
};

export function costUsd(model: string, u: Usage, speed: Speed = "standard"): number | null {
  const p = PRICES[model];
  const times = speed === "fast" ? 2 : 1;
  return p ? (times * (u.input_tokens * p[0] + u.output_tokens * p[1] + u.cache_read_tokens * p[2] + u.cache_write_tokens * p[0] * 1.25)) / 1_000_000 : null;
}
