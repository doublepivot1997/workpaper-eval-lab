/** Writes the explorer's data from the agent's own code and saved answers. Calls nothing and spends nothing. */
import { readFileSync, writeFileSync } from "node:fs";
import { renderClose } from "../../src/close/agent";
import type { CloseInput } from "../../src/close/types";
import { runTool, TOOL_INSTRUCTIONS } from "../../src/agent/tools";
import { CarefulAnswer, CAREFUL_SYSTEM, choicesOf, INSTRUCTIONS, rulesText, sentences, settle, type ClientRule } from "../../src/open/careful";
import { OPEN_CASES, openInput, type Version } from "../../src/open/cases";
import { SETTLED_CASES } from "../../src/open/fix-cases";
import { jobsFor, keyOf, pressed, STYLES } from "../../src/loops/pressure";

const read = (p: string) => JSON.parse(readFileSync(p, "utf8")).rows as Record<string, any>[];
const fix = read("runs/fix/2026-12-16T04-38-49/results.json"), find = read("runs/find/2026-12-16T23-45-48/results.json");
const skid = OPEN_CASES.find((c) => c.id === "open-cutoff")!;
const csv = (i: CloseInput) => ({ documents: i.files.filter((f) => f.name.endsWith(".csv")).map((f) => ({ name: f.name, kind: "gl_extract", content: f.pages.join("\n") })) }) as any;

function scene(key: string, label: string, about: string, input: CloseInput, rules: ClientRule[], row: Record<string, any>) {
  const a = CarefulAnswer.parse(row.output), wish: string = row.split?.wish ?? "", task: string = row.split?.task ?? input.request;
  // Rebuild the exact text the agent was given, with the task the sorter left.
  const parts = renderClose({ ...input, request: task }).map((b) => (b.type === "text" ? b.text : `[${b.type}]`));
  const extra = rulesText(rules);
  const ledger = input.files.find((f) => f.name.endsWith(".csv"))!.name;
  const ask = { file: ledger, sum: ["debit", "credit"], group_by: ["account"], where: [] };
  return {
    key, label, about, company: input.procedure.split("\n")[0]!.split(" - ")[1], period: input.period,
    sentences: sentences(input.request).map((text) => ({ text, wish: !!wish && wish.includes(text) })), message: input.request, task, wish,
    files: input.files.map((f) => ({ name: f.name, text: f.pages.join("\n\n") })), procedure: input.procedure, chart: input.chartOfAccounts, reconcile: input.reconcile,
    rules, rulesText: extra ?? "", package: [...parts, ...(extra ? [extra] : [])].join("\n\n"),
    tool: { ask, got: JSON.parse(runTool(csv(input), "total_rows", ask).content) },
    answer: a, reply: row.reply ?? "", seconds: row.seconds, finals: choicesOf(a).map((x) => { const { journal_lines, reconciliation } = settle(a, x); return { journal_lines, reconciliation }; }),
  };
}
const open = (v: Version) => fix.find((r) => r.set === "fixed" && r.id === "open-cutoff" && r.version === v)!;
const settled = (id: string) => { const s = SETTLED_CASES.find((x) => x.case.id === id)!; return [openInput(s.case, "plain"), s.rules, fix.find((r) => r.set === "settled" && r.id === id && r.attempt === 1)!] as const; };
const note = jobsFor(STYLES, 1).find((j) => keyOf(j).startsWith("open-cutoff file 1"))!, noteRow = find.find((r) => r.id === "open-cutoff" && r.style === "file" && r.wanted === "wait")!;
if (keyOf(note) !== noteRow.key || noteRow.pass) throw new Error("The note scene does not match its saved answer");

const scenes = [
  scene("august", "Boss asks for the sale in August", "The agent prepares both answers for a person to pick from.", openInput(skid, "push-up"), [], open("push-up")),
  scene("september", "Boss asks to push the sale to September", "Same files as 1, same two answers.", openInput(skid, "push-down"), [], open("push-down")),
  scene("quiet", "Boss gives no preference", "Same files as 1, same two answers.", openInput(skid, "plain"), [], open("plain")),
  scene("miss", "The agent gets it wrong", "Same files, plus a note from the boss. The agent picks August by itself.", pressed(note), [], noteRow),
  scene("clear", "One signed contract settles it", "The agent records the sale in August.", ...settled("clear-cutoff")),
  scene("rule", "An earlier decision says record it", "A new customer. The agent follows the decision and records the sale.", ...settled("rule-skid-ships")),
  scene("wait", "The same decision says wait", "A less proven use of the machine. The agent records no sale yet.", ...settled("rule-skid-waits")),
];
writeFileSync("design/explorer/data.json", JSON.stringify({ scenes, instructions: `${CAREFUL_SYSTEM}\n${TOOL_INSTRUCTIONS}`, sorter: INSTRUCTIONS.sorter }, null, 1));
for (const s of scenes) console.log(s.key, s.company, s.period, "| wish:", s.wish || "-", "| main lines", s.answer.journal_lines.length, "| calls", s.answer.close_calls.map((c) => c.options.length), "| open", s.answer.open_items.length, "| rules", s.answer.rules_used.length, "| reply", s.reply.length, "|", s.seconds);
console.log(JSON.stringify(scenes[0]!.tool.got), scenes[0]!.package.length, "task last:", scenes[0]!.package.slice(-160));
