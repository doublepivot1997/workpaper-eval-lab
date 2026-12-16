import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { costUsd, RunFailed, runModelAgent } from "../src/agent/model";
import { CASES } from "../src/cases/catalog";
import { runChecks } from "../src/checks";
import { toAgentInput } from "../src/types";

/** A fake model that plays back scripted replies, so the tool loop is tested without spending anything. */
function fake(replies: (Record<string, unknown> | Error)[]) {
  const requests: Anthropic.MessageStreamParams[] = [];
  const client = {
    messages: {
      stream(params: Anthropic.MessageStreamParams) {
        requests.push(structuredClone(params));
        const reply = replies[requests.length - 1]!;
        return {
          on() {},
          async finalMessage() {
            if (reply instanceof Error) throw reply;
            return { usage: { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000 }, ...reply };
          },
        };
      },
    },
  } as unknown as Anthropic;
  return { client, requests };
}

const c = CASES.find((x) => x.id === "payout-01")!;
const input = toAgentInput(c);
const REPORT = c.documents[0]!;
const answer = {
  decision: "post",
  entry: { date: "2026-03-31", memo: "m", lines: c.expected.entry!.lines.map((l) => ({ account: l.account, debit_cents: l.debit, credit_cents: l.credit })) },
  key_figures: Object.entries(c.expected.keyFigures!).map(([name, cents]) => ({ name, cents })),
  question: null, flag_reason: null, explanation: "x",
  evidence: [{ document: REPORT.name, quote: REPORT.content.split("\n")[1] }],
};
const done = { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(answer) }] };
const call = {
  stop_reason: "tool_use",
  content: [
    { type: "text", text: "Adding up the fees first." }, // plain words beside a tool call must not be read as the answer
    { type: "tool_use", id: "t1", name: "total_rows", input: { file: REPORT.name, sum: ["fee"], group_by: [], where: [] } },
    { type: "tool_use", id: "t2", name: "total_rows", input: { file: "missing.csv", sum: ["fee"], group_by: [], where: [] } },
  ],
};

describe("agent loop", () => {
  it("runs tool calls, returns every result, and reads the final answer", async () => {
    const { client, requests } = fake([call, done]);
    const run = await runModelAgent(client, input, "claude-opus-5-5", "high", true);
    expect(runChecks(c, run.output).outcome).toBe("correct");
    const [, assistant, results] = requests[1]!.messages;
    expect(assistant!.content).toEqual(call.content);
    expect(results!.content).toMatchObject([
      { type: "tool_result", tool_use_id: "t1", content: expect.stringContaining(String(c.expected.keyFigures!.processing_fees)) },
      { type: "tool_result", tool_use_id: "t2", is_error: true },
    ]);
    expect(run.toolCalls).toHaveLength(2);
    expect(run.usage).toEqual({ input_tokens: 20, output_tokens: 10, cache_write_tokens: 200, cache_read_tokens: 2000 });
    expect(costUsd("claude-opus-5-5", run.usage)).toBeCloseTo((20 * 4 + 10 * 20 + 2000 * 0.2 + 200 * 5) / 1e6, 10);
  });

  it("sends no tools when they are switched off", async () => {
    const { client, requests } = fake([done]);
    await runModelAgent(client, input, "claude-opus-5-5", "high", false);
    expect(requests[0]!.tools).toBeUndefined();
    expect(requests[0]!.system).not.toContain("total_rows");
  });

  it("marks a cut-off or unparseable answer unreadable, and stops a loop that never ends", async () => {
    const run = async (replies: Record<string, unknown>[]) => runChecks(c, (await runModelAgent(fake(replies).client, input, "claude-opus-5-5", "high", true)).output).outcome;
    expect(await run([{ ...done, stop_reason: "max_tokens" }])).toBe("invalid");
    expect(await run([{ ...done, content: [{ type: "text", text: "sorry" }] }])).toBe("invalid");
    expect(await run(Array.from({ length: 30 }, () => call))).toBe("invalid");
  });

  it("reports a failed request with what it had already cost", async () => {
    const err = await runModelAgent(fake([call, new Error("down")]).client, input, "claude-opus-5-5", "high", true).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RunFailed);
    expect((err as RunFailed).usage.output_tokens).toBe(5);
  });
});
