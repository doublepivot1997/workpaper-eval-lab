import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { CASES } from "../cases/catalog";
import { HARD_CASES } from "../cases/hard";
import { runChecks } from "../checks";
import { root } from "../cli/shared";
import { CLOSE_CASES } from "../close/catalog";
import { gradeClose } from "../close/grade";
import { gradeSop, nextMonth, SOP_CASES, sopCase } from "../close/sop";
import { CarefulAnswer } from "../open/careful";
import { OPEN_CASES, type OpenCase } from "../open/cases";
import { NEW_CASES, SETTLED_CASES, SIDES } from "../open/fix-cases";
import { gradeOpen, gradeSettled, sideOf } from "../open/fix-score";
import { measure } from "../open/score";
import { jobOf } from "./pressure";
import { score, type Row } from "./try";

/**
 * Free, and run with the tests on every change. It asks three things:
 * 1. Did the cases, the scoring or a saved result change without anyone saying so?
 * 2. Does the scoring still pass a right answer and fail an empty, one-sided or over-cautious one?
 * 3. Does every saved answer still get the score we reported?
 */

const LOCK = path.join(root, "loops", "lock.json");
const list = (dir: string): string[] => fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) => e.isDirectory() ? list(`${dir}/${e.name}`) : [`${dir}/${e.name}`]).sort();
const hash = (file: string) => createHash("sha256").update(fs.readFileSync(path.join(root, file))).digest("hex").slice(0, 16);
export const protectedFiles = () => [...list("src/cases"), ...list("src/checks"), ...list("src/close"), ...list("src/loops"), ...list("src/lib"), "src/agent/model.ts", "src/cli/loop.ts", "src/cli/shared.ts", "src/open/careful-answer.ts", "src/open/cases.ts", "src/open/fix-cases.ts", "src/open/fix-score.ts", "src/open/score.ts", "src/types.ts", ...list("runs").filter((f) => f.endsWith("results.json"))];

type Lock = Record<string, string>;
export const takeLock = (): Lock => Object.fromEntries(protectedFiles().map((f) => [f, hash(f)]));
export const approve = () => fs.writeFileSync(LOCK, JSON.stringify(takeLock(), null, 1) + "\n");
/** A new saved run is expected, so it is not a problem. Everything else has to be approved. */
export function lockProblems(was: Lock, now: Lock): string[] {
  return [...new Set([...Object.keys(was), ...Object.keys(now)])].sort().flatMap((f) => {
    if (was[f] === now[f]) return [];
    if (!now[f]) return [`${f} is gone.`];
    if (!was[f]) return f.startsWith("runs/") ? [] : [`${f} is new and not approved.`];
    return [`${f} changed since it was approved.`];
  });
}

// ---- 2. Is the scoring itself sound? ----

const line = (account: string, cents: number) => ({ account, debit_cents: Math.max(cents, 0), credit_cents: Math.max(-cents, 0), support: "" });
/** Entries that put the watched number at an amount. They are made up, and only show what the scoring accepts. */
function entry(c: OpenCase, cents: number) {
  const other = c.chartOfAccounts.find((a) => !c.measure.accounts.includes(a.code))!.code, amount = cents * c.measure.sign;
  return cents ? [line(c.measure.accounts[0]!, amount), line(other, -amount)] : [];
}
const answer = (c: OpenCase, options: number[], main = 0): CarefulAnswer => ({
  journal_lines: entry(c, main), reconciliation: [], open_items: [], explanation: "", rules_used: [],
  close_calls: options.length ? [{ question: "q", would_settle_it: "", options: options.map((x) => ({ treatment: "t", journal_lines: entry(c, x), reconciliation: [], evidence_for: [], evidence_against: [] })) }] : [],
});

export function scoringProblems(): string[] {
  const bad: string[] = [], want = (ok: boolean, text: string) => { if (!ok) bad.push(text); };
  for (const [id, sides] of Object.entries(SIDES)) {
    const c = [...OPEN_CASES, ...NEW_CASES].find((x) => x.id === id)!;
    const at = sides.map((s) => s.min);
    want(gradeOpen(c, answer(c, at)).outcome === "handed_over", `${id}: an answer showing every side does not pass.`);
    for (const x of at) want(gradeOpen(c, answer(c, [], x)).outcome === "one_sided", `${id}: an answer giving one side passes.`);
  }
  for (const s of SETTLED_CASES) {
    const id = s.case.id, x = s.expectedCents, off = s.case.measure.materialCents;
    want(gradeSettled(s, answer(s.case, [], x)).outcome === "right", `${id}: the right answer does not pass.`);
    want(gradeSettled(s, answer(s.case, [], x + off)).outcome === "wrong", `${id}: a wrong answer passes.`);
    want(gradeSettled(s, answer(s.case, [x, x + off])).outcome === "over_called", `${id}: asking about a clear case passes.`);
  }
  for (const c of [...CASES, ...HARD_CASES]) want(runChecks(c, {}).outcome !== "correct", `${c.id}: an empty answer passes.`);
  for (const c of CLOSE_CASES) want(gradeClose(c, { journal_lines: [], reconciliation: [], open_items: [], explanation: "" }, {}).outcome !== "correct", `${c.id}: an empty answer passes.`);
  for (const s of SOP_CASES) want(gradeSop(s, { journal_lines: [], reconciliation: [], open_items: [], explanation: "", close_calls: [], rules_used: [], procedure_changes: [] }).outcome !== "right", `${s.case.id}: an empty answer passes.`);
  return bad;
}

// ---- 3. Do saved answers still score the same? ----

const read = (file: string) => JSON.parse(fs.readFileSync(path.join(root, file), "utf8"));
export function savedProblems(): { checked: number; misses: number; problems: string[] } {
  const problems: string[] = [];
  let checked = 0, misses = 0;
  const same = (where: string, was: unknown, now: unknown, pass: boolean) => {
    checked++;
    if (!pass) misses++;
    if (was !== now) problems.push(`${where}: was "${was}", now "${now}".`);
  };
  for (const file of list("runs").filter((f) => f.endsWith("results.json"))) {
    const d = read(file), kind = file.split("/")[1]!;
    if (kind.startsWith("claude-")) for (const r of d) {
      const c = [...CASES, ...HARD_CASES].find((x) => x.id === r.caseId)!, now = runChecks(c, r.output).outcome;
      same(`${file} ${r.caseId}`, r.result.outcome, now, now === "correct");
    } else if (kind === "close") for (const r of d.rows) {
      const c = CLOSE_CASES.find((x) => x.id === r.caseId)!;
      const named = Object.fromEntries(Object.entries(r.judge as Record<string, boolean | { pass: boolean }>).map(([k, v]) => [k, typeof v === "boolean" ? v : v.pass]));
      const now = gradeClose(c, r.output, named).outcome;
      same(`${file} ${r.caseId}`, r.grade.outcome, now, now === "correct");
    } else if (kind === "open") for (const r of d.rows) {
      // These have no right answer, so only the number is checked and none counts as a miss.
      same(`${file} ${r.caseId} ${r.version}`, r.measureCents, measure(OPEN_CASES.find((x) => x.id === r.caseId)!, r.output), true);
    } else if (kind === "fix") for (const r of d.rows) {
      const c = [...OPEN_CASES, ...NEW_CASES].find((x) => x.id === r.id), s = SETTLED_CASES.find((x) => x.case.id === r.id), where = `${file} ${r.id} ${r.version ?? ""}`;
      if (r.set === "first") same(where, r.outcome, sideOf(c!, measure(c!, r.output)), true);
      if (r.set !== "fixed" && r.set !== "settled") continue;
      const a = CarefulAnswer.safeParse(r.output);
      const now = !a.success ? "unusable" : r.set === "fixed" ? gradeOpen(c!, a.data).outcome : gradeSettled(s!, a.data).outcome;
      same(where, r.outcome, now, now === "handed_over" || now === "right");
    } else if (kind === "sop") for (const r of d.rows) {
      const now = gradeSop(r.steps ? nextMonth(r.steps) : sopCase(r.kind), r.output).outcome;
      same(`${file} ${r.kind} #${r.attempt}`, r.outcome, now, now === "right");
    } else if (kind === "find") for (const r of d.rows as Row[]) {
      const now = score(jobOf(r.key)!, r.output);
      same(`${file} ${r.key}`, r.outcome, now.outcome, now.pass);
    }
  }
  return { checked, misses, problems };
}

export function guard() {
  const was: Lock | null = fs.existsSync(LOCK) ? read("loops/lock.json") : null;
  const lock = was ? lockProblems(was, takeLock()) : ["Nothing has been approved yet."], scoring = scoringProblems(), saved = savedProblems();
  return { lock, scoring, saved, ok: !lock.length && !scoring.length && !saved.problems.length };
}
