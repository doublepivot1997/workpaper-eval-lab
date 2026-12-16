import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { amountToCents, parseCsv } from "../lib/csv";
import type { AgentInput } from "../types";

/**
 * Two general spreadsheet-style tools, so the agent does not add long columns in its head.
 * They know nothing about the procedure or the answer. The agent still decides which rows and which
 * figures matter, and what to do about them.
 */

const TotalRows = z.object({
  file: z.string(),
  sum: z.array(z.string()).min(1),
  group_by: z.array(z.string()),
  where: z.array(z.object({ column: z.string(), op: z.enum(["equals", "not_equals", "contains", "at_least", "at_most"]), value: z.string() })),
});
const Calculate = z.object({ expressions: z.array(z.string()).min(1) });

export const TOOLS: Anthropic.Tool[] = [
  {
    name: "total_rows",
    description:
      "Add up amount columns in one of the CSV files. Returns the row count and the exact totals in whole cents, per group if group_by is given, plus a grand total. Use it whenever a figure is a sum of rows in a file.",
    strict: true,
    input_schema: {
      type: "object",
      additionalProperties: false,
      required: ["file", "sum", "group_by", "where"],
      properties: {
        file: { type: "string", description: "File name exactly as given" },
        sum: { type: "array", items: { type: "string" }, description: "Amount columns to add up" },
        group_by: { type: "array", items: { type: "string" }, description: "Columns to group by. Empty for one overall total" },
        where: {
          type: "array",
          description: "Conditions a row must meet, all of them. Empty for every row. at_least and at_most compare text, which works for YYYY-MM-DD dates",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["column", "op", "value"],
            properties: { column: { type: "string" }, op: { type: "string", enum: ["equals", "not_equals", "contains", "at_least", "at_most"] }, value: { type: "string" } },
          },
        },
      },
    },
  },
  {
    name: "calculate",
    description:
      "Work out arithmetic exactly. Takes a list of expressions using numbers, + - * / and parentheses, plus floor(x) and round(x). Work in whole cents. Example: [\"floor(1200000 / 7)\", \"1200000 - 6 * 171428\"].",
    strict: true,
    input_schema: {
      type: "object",
      additionalProperties: false,
      required: ["expressions"],
      properties: { expressions: { type: "array", items: { type: "string" } } },
    },
  },
];

export const TOOL_INSTRUCTIONS = `
You have two tools. Use total_rows for any figure that is a sum of rows in a file, and calculate for other arithmetic. Do not add up rows yourself. You can make several calls at once. Reading the files, checking them against each other, and deciding what to do is still your job.`;

/** Small arithmetic parser, so no model-written text is ever run as code. */
export function evaluate(expression: string): number {
  const tokens = expression.match(/\d+(?:\.\d+)?|floor|round|[-+*/()]|\S/g) ?? [];
  let i = 0;
  const fail = (): never => {
    throw new Error(`Cannot read "${expression}". Use numbers, + - * /, parentheses, floor() and round().`);
  };
  const expect = (t: string) => void (tokens[i++] === t || fail());
  const sumOf = (): number => {
    let v = product();
    while (tokens[i] === "+" || tokens[i] === "-") v = tokens[i++] === "+" ? v + product() : v - product();
    return v;
  };
  const product = (): number => {
    let v = unary();
    while (tokens[i] === "*" || tokens[i] === "/") v = tokens[i++] === "*" ? v * unary() : v / unary();
    return v;
  };
  const unary = (): number => {
    const t = tokens[i++];
    if (t === "-") return -unary();
    if (t === "floor" || t === "round") {
      expect("(");
      const v = sumOf();
      expect(")");
      return t === "floor" ? Math.floor(v) : Math.round(v);
    }
    if (t === "(") {
      const v = sumOf();
      expect(")");
      return v;
    }
    return t !== undefined && /^\d/.test(t) ? Number(t) : fail();
  };
  const value = sumOf();
  if (i !== tokens.length || !Number.isFinite(value)) fail();
  return value;
}

function totalRows(input: AgentInput, q: z.infer<typeof TotalRows>): string {
  const doc = input.documents.find((d) => d.name === q.file);
  if (!doc) throw new Error(`No file named ${q.file}. Files: ${input.documents.map((d) => d.name).join(", ")}`);
  if (!doc.name.endsWith(".csv")) throw new Error(`${q.file} is not a CSV file`);
  const { columns, rows } = parseCsv(doc.content);
  for (const c of [...q.sum, ...q.group_by, ...q.where.map((w) => w.column)]) if (!columns.includes(c)) throw new Error(`No column "${c}" in ${q.file}. Columns: ${columns.join(", ")}`);
  const keep = rows.filter((r) =>
    q.where.every(({ column, op, value }) => {
      const cell = r[column]!;
      return op === "equals" ? cell === value : op === "not_equals" ? cell !== value : op === "contains" ? cell.includes(value) : op === "at_least" ? cell >= value : cell <= value;
    }),
  );
  const add = (rs: typeof rows) => ({
    rows: rs.length,
    total_cents: Object.fromEntries(
      q.sum.map((c) => [
        c,
        rs.reduce((a, r) => {
          const v = r[c] === "" ? 0 : amountToCents(r[c]!); // a blank debit or credit cell is zero
          if (v === null) throw new Error(`Column "${c}" has a value that is not an amount: ${r[c]}`);
          return a + v;
        }, 0),
      ]),
    ),
  });
  const groups = new Map<string, typeof rows>();
  if (q.group_by.length) for (const r of keep) {
    const key = JSON.stringify(q.group_by.map((g) => r[g]));
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  return JSON.stringify({
    ...(q.group_by.length ? { groups: [...groups].map(([key, rs]) => ({ ...Object.fromEntries(q.group_by.map((g, i) => [g, (JSON.parse(key) as string[])[i]])), ...add(rs) })) } : {}),
    all: add(keep),
  });
}

/** Run one tool call. Mistakes come back as a readable error so the agent can correct itself. */
export function runTool(input: AgentInput, name: string, raw: unknown): { content: string; is_error?: true } {
  try {
    if (name === "total_rows") return { content: totalRows(input, TotalRows.parse(raw)) };
    if (name === "calculate") return { content: JSON.stringify(Calculate.parse(raw).expressions.map((e) => ({ expression: e, result: evaluate(e) }))) };
    throw new Error(`Unknown tool ${name}`);
  } catch (err) {
    return { content: err instanceof Error ? err.message : String(err), is_error: true };
  }
}
