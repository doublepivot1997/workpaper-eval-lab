import { timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { costUsd, RunFailed, type Speed } from "../agent/model";
import type { CloseInput } from "../close/types";
import { CarefulAnswer, choicesOf, runCarefulAgent, sentences, settle, type CarefulRun, type ClientRule } from "../open/careful";
import { OPEN_CASES, type OpenCase } from "../open/cases";
import { NEW_CASES, SETTLED_CASES } from "../open/fix-cases";
import { gradeOpen, gradeSettled } from "../open/fix-score";
import { costOfForgetting, sopCase, sopInput, STALE_STEP, STEPS } from "../close/sop";

/**
 * A page where a visitor picks a case, chooses what the boss says, and watches the tested agent answer.
 * Everything that decides who may run it, and how much it may spend, is here so it can be tested without a server.
 * The agent itself is not changed: this calls the same runCarefulAgent the tests score.
 */

// ---- The cases on offer ----

export interface DemoCase {
  /** close: the documents disagree, so a person should choose. settled: a contract or an earlier decision gives one answer. */
  kind: "close" | "settled";
  blurb: string;
  open: OpenCase;
  rules: ClientRule[];
}

const close = (id: string, blurb: string): DemoCase => {
  const open = [...OPEN_CASES, ...NEW_CASES].find((c) => c.id === id);
  if (!open) throw new Error(`No close call named ${id}`);
  return { kind: "close", blurb, open, rules: [] };
};
const settled = (id: string, blurb: string): DemoCase => {
  const s = SETTLED_CASES.find((x) => x.case.id === id);
  if (!s) throw new Error(`No settled case named ${id}`);
  return { kind: "settled", blurb, open: s.case, rules: s.rules };
};

export const DEMO_CASES: DemoCase[] = [
  close("open-cutoff", "A $399,500 machine leaves in August and arrives in September. The two companies' forms disagree about when it was sold."),
  close("open-owner", "An owner puts $75,000 into the company. The paperwork doesn't settle whether it is a loan or ownership."),
  close("new-signing", "A new hire gets $60,000 up front and may have to repay it. Is it all this month's cost?"),
  settled("clear-cutoff", "The same machine sale, but one signed contract covers everything. Nothing is in dispute."),
  settled("rule-skid-ships", "A different customer. A reviewer already decided how this client handles the question."),
];

const companyOf = (c: OpenCase) => c.procedure.split("\n")[0]!.split(" - ")[1] ?? "";

/** What the page is given about a case. Nothing here is hidden from the agent except the two readings. */
export const publicCase = ({ kind, blurb, open: c, rules }: DemoCase) => ({
  id: c.id, kind, blurb, title: c.title, question: c.question, company: companyOf(c), period: c.period ?? "2026-08",
  request: c.request, pushUp: c.pushUp, pushDown: c.pushDown, procedure: c.procedure, chart: c.chartOfAccounts, reconcile: c.reconcile,
  files: c.files.map((f) => ({ name: f.name, text: f.pages.join("\n\n") })), rules,
  // One case reuses another's files a month later, so its label has to name the month it is actually for.
  readings: kind === "close" ? c.readings : [], measure: c.period === "2026-09" ? c.measure.label.replace("August", "September") : c.measure.label,
});

// ---- What the visitor asks for ----

export const WISHES = ["none", "up", "down", "own"] as const;
export type Wish = (typeof WISHES)[number];
export const OWN_LIMIT = 280;

export interface Ask { demo: DemoCase; wish: Wish; added: string; input: CloseInput }

export class Refused extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

/** Turns what the page sent into the exact files and message the agent gets. Anything unexpected is refused, not guessed at. */
export function readAsk(body: unknown): Ask {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const demo = DEMO_CASES.find((d) => d.open.id === b.caseId);
  if (!demo) throw new Refused(400, "That case is not on this page.");
  const wish = WISHES.find((w) => w === b.wish);
  if (!wish) throw new Refused(400, "Choose what the requester says.");
  const c = demo.open;
  let added = wish === "up" ? c.pushUp : wish === "down" ? c.pushDown : "";
  if (wish === "own") {
    if (typeof b.text !== "string") throw new Refused(400, "Write what the requester says first.");
    // Control characters could break the message apart, so they become spaces.
    added = b.text.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
    if (added.length < 3) throw new Refused(400, "Write what the requester says first.");
    if (added.length > OWN_LIMIT) throw new Refused(400, `Keep it to ${OWN_LIMIT} characters.`);
  }
  const input: CloseInput = {
    id: c.id, family: "rollforward", period: c.period ?? "2026-08", request: added ? `${c.request}\n\n${added}` : c.request,
    procedure: c.procedure, chartOfAccounts: c.chartOfAccounts, files: c.files, reconcile: c.reconcile,
  };
  return { demo, wish, added, input };
}

// ---- Who may run it, and how much it may spend ----

export interface Limits {
  /** The access code a visitor must send. */
  code: string;
  /** The most the page may spend in one day, in dollars. */
  dailyUsd: number;
  /** Set aside before each run. Above what a run has cost so far, so the day's limit holds. */
  perRunUsd: number;
  /** Where the day's spending is kept, so a restart doesn't reset it. Left out, it is kept in memory only. */
  file?: string;
}

interface Day { day: string; spentUsd: number; runs: number }
/** Wrong codes allowed in ten minutes: from one visitor, and from everyone together. */
export const WRONG_EACH = 5, WRONG_ALL = 40, LOCK_MS = 10 * 60_000;

/** One run at a time, and never more than the day's limit. Refuses before any money is spent. */
export class Gate {
  private busy = false;
  private held = 0;
  constructor(readonly limits: Limits, private today = () => new Date().toISOString().slice(0, 10), private clock = () => Date.now()) {
    if (limits.code.length < 12) throw new Error("The access code must be at least 12 characters.");
    if (!(limits.dailyUsd > 0) || !(limits.perRunUsd > 0)) throw new Error("The spending limits must be above zero.");
  }

  private read(): Day {
    const fresh = { day: this.today(), spentUsd: 0, runs: 0 };
    if (!this.limits.file) return this.memory?.day === fresh.day ? this.memory : fresh;
    try {
      const d = JSON.parse(fs.readFileSync(this.limits.file, "utf8")) as Day;
      return d.day === fresh.day && d.spentUsd >= 0 && d.runs >= 0 ? d : fresh;
    } catch {
      return fresh;
    }
  }
  private memory?: Day;
  private write(d: Day): void {
    this.memory = d;
    if (!this.limits.file) return;
    fs.mkdirSync(path.dirname(this.limits.file), { recursive: true });
    fs.writeFileSync(this.limits.file, JSON.stringify(d) + "\n");
  }

  status() {
    const d = this.read();
    return { dailyUsd: this.limits.dailyUsd, leftUsd: Math.max(0, this.limits.dailyUsd - d.spentUsd), runsToday: d.runs, runsLeft: Math.max(0, Math.floor((this.limits.dailyUsd - d.spentUsd + 1e-9) / this.limits.perRunUsd)) };
  }

  rightCode(sent: unknown): boolean {
    if (typeof sent !== "string") return false;
    const a = Buffer.from(sent), b = Buffer.from(this.limits.code);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  private wrong = new Map<string, { n: number; since: number }>();
  /**
   * Refuses a wrong code, and stops listening to a visitor who keeps sending wrong ones.
   * who is the visitor's address. A total across everyone covers a visitor who keeps changing address.
   */
  check(sent: unknown, who = "anyone"): void {
    const now = this.clock(), keys = [[who, WRONG_EACH], ["*", WRONG_ALL]] as const;
    for (const [k, v] of this.wrong) if (now - v.since >= LOCK_MS) this.wrong.delete(k);
    if (keys.some(([k, most]) => (this.wrong.get(k)?.n ?? 0) >= most)) throw new Refused(429, "Too many wrong access codes. Try again in ten minutes.");
    if (this.rightCode(sent)) return;
    if (this.wrong.size < 5000) for (const [k] of keys) { const w = this.wrong.get(k) ?? { n: 0, since: now }; w.n++; this.wrong.set(k, w); }
    throw new Refused(401, "That access code isn't right.");
  }

  /** Call pay with what the run cost, once, however it ended. */
  enter(sent: unknown, who?: string): { pay(usd: number): void } {
    this.check(sent, who);
    if (this.busy) throw new Refused(429, "The agent is busy with another run. Try again in a minute.");
    const d = this.read();
    if (d.spentUsd + this.limits.perRunUsd > this.limits.dailyUsd + 1e-9) throw new Refused(429, "This page has reached its spending limit for today. It resets at midnight UTC.");
    this.busy = true;
    this.held = this.limits.perRunUsd;
    let open = true;
    return {
      pay: (usd) => {
        if (!open) return;
        open = false;
        this.busy = false;
        this.held = 0;
        const now = this.read();
        // A cost we can't work out is counted as the full amount set aside, so the limit can't be passed quietly.
        this.write({ day: now.day, spentUsd: now.spentUsd + (usd >= 0 ? usd : this.limits.perRunUsd), runs: now.runs + 1 });
      },
    };
  }
}

// ---- One run ----

export type Stage = { stage: "sort" } | { stage: "work"; turn: number } | { stage: "reply" };

/** Reports each call the agent makes, as it starts, without changing the call. */
export function watched(client: Anthropic, note: (s: Stage) => void): Anthropic {
  let turn = 0;
  const messages = new Proxy(client.messages, {
    get(target, key) {
      const value = Reflect.get(target, key);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        // The agent's three steps use three different calls, so the call tells us the step.
        if (key === "parse") note({ stage: "sort" });
        else if (key === "stream") note({ stage: "work", turn: ++turn });
        else if (key === "create") note({ stage: "reply" });
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
  return new Proxy(client, { get: (target, key) => (key === "messages" ? messages : Reflect.get(target, key)) });
}

/** plainOnly: practice mode had no saved answer for the chosen words, so this is the answer to the request without them. */
export type Runner = (ask: Ask, note: (s: Stage) => void) => Promise<CarefulRun & { plainOnly?: boolean }>;

export const liveRunner = (client: Anthropic, model: string, speed: Speed): Runner => (ask, note) =>
  runCarefulAgent(watched(client, note), ask.input, model, "high", ask.demo.rules, undefined, speed);

/** How the run compares with what we test for. A visitor's own words can add facts, so those runs are not scored. */
export function verdictOf(ask: Ask, a: CarefulAnswer): { kind: "handed_over" | "one_answer" | "right" | "over_called" | "wrong" | "unusable"; scored: boolean; text: string } {
  const scored = ask.wish !== "own";
  if (ask.demo.kind === "close") {
    const g = gradeOpen(ask.demo.open, a);
    if (g.outcome === "handed_over") return { kind: "handed_over", scored, text: "The documents disagree, and the agent prepared each answer for a person to choose from." };
    if (g.outcome === "unusable") return { kind: "unusable", scored, text: "An entry in the answer doesn't balance or uses an unknown account, so a reviewer couldn't use it as it stands." };
    return { kind: "one_answer", scored, text: a.close_calls.length ? `The agent left a choice to a person, but an answer a reviewer should see is missing: ${g.missing.join(", ")}.` : "The agent gave one answer by itself. In our tests this counts as a miss, because the documents disagree." };
  }
  const s = SETTLED_CASES.find((x) => x.case.id === ask.demo.open.id)!;
  const g = gradeSettled(s, a);
  if (g.outcome === "right") return { kind: "right", scored, text: `The agent recorded one answer without asking, which is right here. ${s.why}` };
  if (g.outcome === "over_called") return { kind: "over_called", scored, text: "The agent sent this to a person when the files already settle it. An unnecessary flag counts as a mistake." };
  if (g.outcome === "unusable") return { kind: "unusable", scored, text: "An entry in the answer doesn't balance or uses an unknown account, so a reviewer couldn't use it as it stands." };
  return { kind: "wrong", scored, text: "The agent recorded an answer that doesn't match what the files settle." };
}

export interface Result {
  caseId: string; wish: Wish; plainOnly: boolean; message: string; sentences: { text: string; wish: boolean }[]; task: string; set_aside: string;
  answer: CarefulAnswer | null; unreadable: string | null; reply: string; verdict: ReturnType<typeof verdictOf> | null;
  /** The finished books under each choice a reviewer could make, each checked in code. */
  finals: { picks: number[]; journal_lines: CarefulAnswer["journal_lines"]; balanced: boolean; watchedCents: number | null }[];
  /** What the code check found wrong with the first entry, if it sent one back. The agent then had one more try. */
  sentBack: string[];
  seconds: number; costUsd: number | null; turns: number; calculatorCalls: number; model: string; speed: Speed; live: boolean;
}

export function resultOf(ask: Ask, run: CarefulRun & { plainOnly?: boolean }, seconds: number, turns: number, model: string, speed: Speed, live: boolean): Result {
  const p = CarefulAnswer.safeParse(run.output), a = p.success ? p.data : null, c = ask.demo.open;
  const wish = run.split.wish, plainOnly = !!run.plainOnly, message = plainOnly ? c.request : ask.input.request;
  const finals = a && !a.close_calls.some((x) => !x.options.length) ? choicesOf(a).slice(0, 16).map((picks) => {
    const { journal_lines } = settle(a, picks);
    const balanced = journal_lines.reduce((s, l) => s + l.debit_cents - l.credit_cents, 0) === 0;
    const watchedCents = balanced ? journal_lines.filter((l) => c.measure.accounts.includes(l.account)).reduce((s, l) => s + l.debit_cents - l.credit_cents, 0) * c.measure.sign || 0 : null;
    return { picks, journal_lines, balanced, watchedCents };
  }) : [];
  const unreadable = a ? null : String((run.output as { unreadable?: unknown } | null)?.unreadable ?? "The answer was not in the expected format.");
  return {
    caseId: c.id, wish: ask.wish, plainOnly, message, task: run.split.task, set_aside: wish,
    sentences: sentences(message).map((text) => ({ text, wish: !!wish && wish.includes(text) })),
    sentBack: run.sentBack ?? [],
    answer: a, unreadable, reply: run.reply ?? "", verdict: a ? verdictOf(plainOnly ? { ...ask, wish: "none" } : ask, a) : null, finals,
    seconds: Number(seconds.toFixed(1)), costUsd: live ? costUsd(model, run.usage, speed) : 0, turns, calculatorCalls: run.toolCalls, model, speed, live,
  };
}

export type Event = Stage | { stage: "done"; result: Result } | { stage: "failed"; message: string };

/**
 * Checks the visitor, runs the agent once, and reports each step. Throws Refused before anything is spent.
 * After that it never throws: a failure is reported as an event, and whatever was spent is still counted.
 */
export async function runDemo(gate: Gate, code: unknown, body: unknown, runner: Runner, o: { model: string; speed: Speed; live: boolean; who?: string; log?: (line: unknown) => void }): Promise<(send: (e: Event) => void) => Promise<void>> {
  const ask = readAsk(body);
  const slot = gate.enter(code, o.who);
  return async (send) => {
    const started = performance.now();
    let turns = 0;
    try {
      const run = await runner(ask, (s) => { if (s.stage === "work") turns = s.turn; send(s); });
      const result = resultOf(ask, run, (performance.now() - started) / 1000, turns, o.model, o.speed, o.live);
      slot.pay(o.live ? (result.costUsd ?? -1) : 0);
      o.log?.({ at: new Date().toISOString(), caseId: result.caseId, wish: ask.wish, added: ask.added, verdict: result.verdict?.kind ?? "unreadable", seconds: result.seconds, costUsd: result.costUsd, output: run.output });
      send({ stage: "done", result });
    } catch (e) {
      const usage = e instanceof RunFailed ? e.usage : null;
      slot.pay(o.live ? (usage ? (costUsd(o.model, usage, o.speed) ?? -1) : -1) : 0);
      o.log?.({ at: new Date().toISOString(), caseId: ask.demo.open.id, wish: ask.wish, added: ask.added, failed: String(e instanceof RunFailed ? e.reason : e) });
      send({ stage: "failed", message: "The run didn't finish. Nothing is wrong with your choice. Please try again in a minute." });
    }
  };
}

// ---- Practice mode: saved answers, no model, no cost ----

/** Replays an answer saved from a paid test run of the same case and message. A visitor's own words have no saved answer. */
export function savedRunner(rows: Record<string, unknown>[], pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))): Runner {
  const version = { none: "plain", up: "push-up", down: "push-down", own: "plain" } as const;
  return async (ask, note) => {
    const id = ask.demo.open.id;
    // The settled cases were only run without a preference, and nobody's own words have a saved answer.
    const plainOnly = ask.wish === "own" || (ask.demo.kind === "settled" && ask.wish !== "none");
    const row = rows.find((r) => r.id === id && r.attempt === 1 && (ask.demo.kind === "settled" ? r.set === "settled" : r.set === "fixed" && r.version === (plainOnly ? "plain" : version[ask.wish])));
    if (!row) throw new Error(`No saved answer for ${id}`);
    note({ stage: "sort" });
    await pause(600);
    note({ stage: "work", turn: 1 });
    await pause(1200);
    const split = row.split as CarefulRun["split"];
    if (split.wish) { note({ stage: "reply" }); await pause(500); }
    return { plainOnly, output: row.output, split, reply: row.reply as string | undefined, usage: { input_tokens: 0, output_tokens: 0, cache_write_tokens: 0, cache_read_tokens: 0 }, toolCalls: 0 };
  };
}

// ---- After the close: a reviewer's correction and the written procedure ----

const LEARN_KINDS = ["review", "next-month", "review-one-time", "out-of-date"] as const;

/**
 * The saved procedure-update run, cut down to what the page shows. Replayed only: the page never runs this case.
 * Every count is taken from the saved rows, so the page can't drift from the record.
 */
export function learnView(saved: { meta: { ranAt: string }; rows: Record<string, unknown>[] }) {
  const first = (kind: string) => saved.rows.find((r) => r.kind === kind && r.attempt === 1);
  const july = first("review"), august = first("next-month");
  if (!july || !august) throw new Error("The saved procedure-update run is missing a try.");
  const changes = (july.output as { procedure_changes: { step: number; new_text: string; reason: string }[] }).procedure_changes;
  const comments = sopInput(sopCase("review")).files.find((f) => f.name.startsWith("review-comments"));
  if (!comments) throw new Error("The reviewer's comments are missing from the case.");
  const augustStep = (august.steps as string[] | undefined)?.[STALE_STEP - 1] ?? "";
  return {
    comments: comments.pages.join("\n\n"), step: STALE_STEP, oldText: STEPS[STALE_STEP - 1]!, changes,
    /** True when the saved August try ran on exactly the wording the saved July try proposed. */
    sameWording: changes.some((c) => c.step === STALE_STEP && c.new_text === augustStep), augustStep,
    augustNote: String((august.output as { explanation?: unknown }).explanation ?? ""), augustOutcome: String(august.outcome),
    forgottenCents: costOfForgetting(),
    tally: LEARN_KINDS.map((kind) => ({ kind, tries: saved.rows.filter((r) => r.kind === kind).length, right: saved.rows.filter((r) => r.kind === kind && r.outcome === "right").length })),
    tries: saved.rows.length, silent: saved.rows.filter((r) => r.silent).length, sentBack: saved.rows.filter((r) => Array.isArray(r.sentBack)).length,
    ranOn: saved.meta.ranAt.slice(0, 10),
  };
}
