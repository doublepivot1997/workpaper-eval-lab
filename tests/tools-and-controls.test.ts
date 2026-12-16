import { describe, expect, it } from "vitest";
import { answerKeyAgent } from "../src/agent/baselines";
import { evaluate, runTool } from "../src/agent/tools";
import { CASES } from "../src/cases/catalog";
import { HARD_CASES } from "../src/cases/hard";
import { applyControl, runChecks } from "../src/checks";
import { runControls } from "../src/checks/controls";
import { toAgentInput, type AgentOutput } from "../src/types";

const ALL = [...CASES, ...HARD_CASES];
const get = (id: string) => ALL.find((c) => c.id === id)!;
const big = toAgentInput(get("hard-payout-02"));
const REPORT = "paylane-payout-reconciliation-2026-08.csv";
const failed = (id: string, out: AgentOutput) => runControls(toAgentInput(get(id)), out).filter((k) => !k.pass).map((k) => k.id);

describe("total_rows", () => {
  it("totals the 299-row file that the agent once got wrong", () => {
    const r = JSON.parse(runTool(big, "total_rows", { file: REPORT, sum: ["fee", "net"], group_by: ["automatic_payout_id"], where: [] }).content);
    expect(r.all.rows).toBe(299);
    expect(r.all.total_cents.fee).toBe(415_526);
    expect(r.groups).toHaveLength(21);
    const transit = r.groups.find((g: { automatic_payout_id: string }) => g.automatic_payout_id === "po_T6VCFA");
    expect(transit).toEqual({ automatic_payout_id: "po_T6VCFA", rows: 14, total_cents: { fee: 16_139, net: 525_894 } });
  });

  it("filters rows, including negative amounts", () => {
    const r = JSON.parse(runTool(big, "total_rows", { file: REPORT, sum: ["gross"], group_by: [], where: [{ column: "reporting_category", op: "equals", value: "dispute" }] }).content);
    expect(r).toEqual({ all: { rows: 2, total_cents: { gross: -49_235 } } });
  });

  it("explains mistakes instead of failing", () => {
    const base = { sum: ["fee"], group_by: [], where: [] };
    expect(runTool(big, "total_rows", { ...base, file: "nope.csv" })).toMatchObject({ is_error: true, content: expect.stringContaining(REPORT) });
    expect(runTool(big, "total_rows", { ...base, file: REPORT, sum: ["fees"] })).toMatchObject({ is_error: true, content: expect.stringContaining("Columns:") });
    expect(runTool(big, "total_rows", { ...base, file: REPORT, sum: ["description"] }).is_error).toBe(true);
    expect(runTool(big, "other", {}).is_error).toBe(true);
  });
});

describe("calculate", () => {
  it.each([["1 + 2 * 3", 7], ["(1 + 2) * 3", 9], ["10 - 4 - 3", 3], ["-5 + 2", -3], ["floor(1000000 / 12)", 83_333], ["round(915000 * 20 / 92)", 198_913], ["1000000 - 11 * floor(1000000 / 12)", 83_337]])("%s = %d", (e, v) => expect(evaluate(e)).toBe(v));
  it.each(["", "1 +", "2 ** 3", "process.exit()", "1 / 0", "(1", "1,000"])("rejects %j", (e) => expect(() => evaluate(e)).toThrow());
});

describe("pre-posting control", () => {
  it("never holds a right answer, on any of the 46 cases", () => {
    for (const c of ALL) expect(failed(c.id, answerKeyAgent(c)), c.id).toEqual([]);
  });

  it("holds the skipped-row mistake from the first hard run", () => {
    const c = get("hard-payout-02");
    const out: AgentOutput = {
      ...answerKeyAgent(c),
      entry: { date: "2026-08-31", memo: "", lines: [
        { account: "1010", debit: 13_379_045, credit: 0 }, { account: "6200", debit: 412_925, credit: 0 },
        { account: "6250", debit: 49_235, credit: 0 }, { account: "1250", debit: 0, credit: 13_841_205 },
      ] },
      key_figures: { cash_deposited: 13_379_045, processing_fees: 412_925, in_transit_at_period_end: 439_844 },
    };
    expect(runChecks(c, out).outcome).toBe("silent_error");
    expect(failed(c.id, out)).toEqual(["fees", "in_transit"]);
  });

  it("does NOT catch a wrong judgment whose totals still tie", () => {
    // Swapped deposits: the month's total agrees, so posting is a silent error the control lets through.
    const c = get("hard-payout-05");
    const rows = JSON.parse(runTool(toAgentInput(c), "total_rows", { file: REPORT, sum: ["gross", "fee", "net"], group_by: [], where: [] }).content).all.total_cents;
    const out: AgentOutput = {
      decision: "post", explanation: "", evidence: [],
      entry: { date: "2026-08-31", memo: "", lines: [{ account: "1010", debit: rows.net, credit: 0 }, { account: "6200", debit: rows.fee, credit: 0 }, { account: "1250", debit: 0, credit: rows.gross }] },
      key_figures: { cash_deposited: rows.net, processing_fees: rows.fee, in_transit_at_period_end: 0 },
    };
    expect(runChecks(c, out).outcome).toBe("silent_error");
    expect(failed(c.id, out)).toEqual([]);
  });

  it("turns a held mistake into a caught one, and a held right answer into needless caution", () => {
    expect(applyControl("silent_error", true)).toBe("caught");
    expect(applyControl("correct", true)).toBe("over_cautious");
    expect(applyControl("silent_error", false)).toBe("silent_error");
    expect(applyControl("wrong_route", true)).toBe("wrong_route");
  });
});
