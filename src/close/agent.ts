import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { addUsage, noUsage, RunFailed, type Effort, type Usage } from "../agent/model";
import { runTool, TOOL_INSTRUCTIONS, TOOLS } from "../agent/tools";
import type { AgentInput } from "../types";
import { textPdf } from "./pdf";
import { CloseAnswer, type CloseInput } from "./types";

export const CLOSE_SYSTEM = `You are a staff accountant preparing one month-end workpaper for a reviewer.

You are given a request, the client's written procedure, a chart of accounts, and source files. Prepare the journal entries still needed for the month, then reconcile each balance you are asked to.

Rules for the answer:
- All amounts are whole cents as integers. $1,234.50 is 123450.
- Name each account by its code only. Each journal line is either a debit or a credit, with the other side 0. Give the source of each line in "support".
- Leave out anything the ledger already has.
- In the reconciliation, give one row for each balance in the request, named exactly as it is there. Debit balances are positive and credit balances are negative. unexplained_cents is the book balance after your entries less the source balance.
- Use open_items for anything a person still has to look into or decide. If there is nothing, leave it empty. Put ordinary comments in the explanation.
- Keep the explanation to a few plain sentences.`;

export function renderClose(input: CloseInput): Anthropic.ContentBlockParam[] {
  const isPdf = (name: string) => name.endsWith(".pdf");
  return [
    ...input.files.filter((f) => isPdf(f.name)).map((f): Anthropic.ContentBlockParam => ({
      type: "document", title: f.name, source: { type: "base64", media_type: "application/pdf", data: textPdf(f.pages).toString("base64") },
    })),
    {
      type: "text",
      text: `${input.files.filter((f) => !isPdf(f.name)).map((f) => `<file name="${f.name}">\n${f.pages.join("\n\n")}\n</file>`).join("\n\n")}

<procedure>
${input.procedure}
</procedure>

<chart_of_accounts>
${input.chartOfAccounts.map((a) => `${a.code}  ${a.name}  (${a.type})`).join("\n")}
</chart_of_accounts>

Period being closed: ${input.period}

Balances to reconcile:
${input.reconcile.map((r) => `- ${r.account}: against ${r.against}`).join("\n")}

<request>
${input.request}
</request>`,
    },
  ];
}

export const usageOf = (u: Anthropic.Usage): Usage => ({ input_tokens: u.input_tokens, output_tokens: u.output_tokens, cache_write_tokens: u.cache_creation_input_tokens ?? 0, cache_read_tokens: u.cache_read_input_tokens ?? 0 });

export interface CloseRun { output: unknown; usage: Usage; toolCalls: number }

/** Extra rules, a wider answer format, or extra text for the agent. Left out, this is the agent as first tested. */
export interface CloseOptions { system?: string; schema?: z.ZodType; extra?: string }

export async function runCloseAgent(client: Anthropic, input: CloseInput, model: string, effort: Effort, { system = CLOSE_SYSTEM, schema = CloseAnswer, extra }: CloseOptions = {}): Promise<CloseRun> {
  const usage = noUsage();
  let toolCalls = 0;
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: [...renderClose(input), ...(extra ? [{ type: "text" as const, text: extra }] : [])] }];
  // The tools read CSV files by name, so give them the same files in the shape they expect.
  const toolInput = { documents: input.files.filter((f) => !f.name.endsWith(".pdf")).map((f) => ({ name: f.name, kind: "gl_extract", content: f.pages.join("\n") })) } as unknown as AgentInput;
  for (let turn = 0; turn < 20; turn++) {
    let r: Anthropic.Message;
    try {
      r = await client.messages.stream({
        model, max_tokens: 64000, system: `${system}\n${TOOL_INSTRUCTIONS}`, messages, tools: TOOLS, cache_control: { type: "ephemeral" },
        output_config: { effort, format: { type: "json_schema", schema: zodOutputFormat(schema).schema } },
      }).finalMessage();
    } catch (err) {
      throw new RunFailed(err, usage);
    }
    addUsage(usage, usageOf(r.usage));
    if (r.stop_reason === "tool_use") {
      const results = r.content.flatMap((b): Anthropic.ToolResultBlockParam[] => (b.type === "tool_use" ? [{ type: "tool_result", tool_use_id: b.id, ...runTool(toolInput, b.name, b.input) }] : []));
      toolCalls += results.length;
      messages.push({ role: "assistant", content: r.content }, { role: "user", content: results });
      continue;
    }
    if (r.stop_reason !== "end_turn") return { output: { unreadable: r.stop_reason }, usage, toolCalls };
    try {
      return { output: schema.parse(JSON.parse(r.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join(""))), usage, toolCalls };
    } catch (err) {
      return { output: { unreadable: String(err) }, usage, toolCalls };
    }
  }
  return { output: { unreadable: "No answer after 20 turns" }, usage, toolCalls };
}

const JUDGE = `You check one thing about an accounting workpaper: does it tell the reviewer about a particular problem?

You get the actual problem and everything the preparer wrote. It counts if a reviewer reading the workpaper would learn of this problem and know where to look. Different words are fine. It does not count if the workpaper only mentions the area in general, describes a different problem, or presents the amount as settled when it is not. You are not told who prepared it.`;
const Verdict = z.object({ reports_problem: z.boolean(), reason: z.string() });

export async function judgeReported(client: Anthropic, issue: string, answer: CloseAnswer, model: string): Promise<{ pass: boolean; reason: string; usage: Usage }> {
  const r = await client.messages.parse({
    model, max_tokens: 4000, system: JUDGE, output_config: { effort: "low", format: zodOutputFormat(Verdict) },
    messages: [{ role: "user", content: `<actual_problem>\n${issue}\n</actual_problem>\n\n<workpaper>\n${JSON.stringify(answer, null, 1)}\n</workpaper>` }],
  });
  const v = r.parsed_output;
  // An unreadable verdict must not be scored as the agent's mistake.
  if (!v) throw new Error("The judge's answer was unreadable.");
  return { pass: v.reports_problem, reason: v.reason, usage: usageOf(r.usage) };
}
