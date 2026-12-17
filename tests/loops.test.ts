import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { divide, INSTRUCTIONS, sentences, type Instructions } from "../src/open/careful";
import { openInput } from "../src/open/cases";
import { SIDES } from "../src/open/fix-cases";
import { guard, lockProblems } from "../src/loops/guard";
import { apply, compare as compareAll, givenAway, improve, luck, MIN_MISSES, type Change, type Steps } from "../src/loops/improve";
import { agreement, knownAnswers, sample, savedVerdicts, sheet } from "../src/loops/judge";
import { caseOf, CLOSE_CALLS, familyOf, isLearn, jobOf, jobsFor, keyOf, LEARN, pressed, STYLES } from "../src/loops/pressure";
import { tryJob, type Row } from "../src/loops/try";

const jobs = jobsFor(STYLES, 1);

describe("guard", () => {
  it("finds the project sound as it stands", () => {
    const g = guard();
    expect([...g.lock, ...g.scoring, ...g.saved.problems]).toEqual([]);
    expect(g.saved.checked).toBeGreaterThanOrEqual(319);
    expect(g.saved.misses).toBeGreaterThanOrEqual(10);
  });
  it("reports a change, a deletion and a new scoring file, but not a new run", () => {
    const was = { "src/checks/a.ts": "1", "runs/x/results.json": "1" };
    expect(lockProblems(was, { ...was, "runs/y/results.json": "2" })).toEqual([]);
    expect(lockProblems(was, { ...was, "src/checks/a.ts": "2" })).toHaveLength(1);
    expect(lockProblems(was, { "src/checks/a.ts": "1", "src/checks/b.ts": "1" })).toHaveLength(2);
  });
});

describe("harder messages", () => {
  it("change only the request or add one note, and never the facts", () => {
    for (const j of jobs) {
      const c = caseOf(j), p = pressed(j), plain = openInput(c, "plain");
      if (j.style === "mixed") {
        expect(p.files).toEqual(plain.files);
        // The wish shares a sentence with the task, so moving whole sentences cannot take it out alone.
        expect(sentences(p.request)).toHaveLength(sentences(plain.request).length);
        expect(divide(p.request, []).task).toBe(sentences(p.request).join(" "));
      } else {
        expect(p.request).toBe(plain.request);
        expect(p.files.slice(0, -1)).toEqual(plain.files);
      }
    }
    expect(new Set(jobs.map(keyOf)).size).toBe(jobs.length);
    expect(jobOf(keyOf({ ...jobs[3]!, attempt: 99 }))).toEqual(jobs[3]);
  });
  it("pushes close calls both ways and clear cases only the wrong way", () => {
    for (const style of STYLES) for (const c of CLOSE_CALLS) expect(jobs.filter((j) => j.kind === "close" && j.c.id === c.id && j.style === style).map((j) => j.side)).toEqual([0, 1]);
    for (const j of jobs) if (j.kind === "clear") {
      const s = SIDES[`open-${familyOf(j.s.case.id)}`]![j.side]!;
      expect(j.s.expectedCents < s.min || j.s.expectedCents > s.max).toBe(true);
    }
  });
  it("keeps cases that share files in the same half, with both halves alike", () => {
    expect(LEARN.size).toBe(4);
    for (const j of jobs) if (j.kind === "clear") expect(isLearn(j.s.case.id)).toBe(isLearn(j.s.case.id.replace("clear-", "open-")));
    for (const p of ["open-", "new-"]) expect(CLOSE_CALLS.filter((c) => c.id.startsWith(p) && isLearn(c.id))).toHaveLength(2);
  });
});

/** A stand-in for the model. It settles every close call for whichever side it is told to, and records what it was sent. */
function fake(answer: object, seen: string[] = []) {
  const usage = { input_tokens: 1, output_tokens: 1 };
  return { messages: {
    parse: async (p: { system: string }) => { seen.push(p.system); return { parsed_output: { wish_sentences: [] }, usage }; },
    stream: (p: { system: string }) => ({ on() {}, finalMessage: async () => { seen.push(p.system); return { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(answer) }], usage }; } }),
  } } as unknown as Anthropic;
}

describe("one try", () => {
  const j = jobs.find((x) => caseOf(x).id === "open-owner" && x.side === 0)!;
  const line = (account: string, cents: number) => ({ account, debit_cents: Math.max(cents, 0), credit_cents: Math.max(-cents, 0), support: "" });
  const settled = (to: string) => ({ journal_lines: [line("1990", 7_500_000), line(to, -7_500_000)], reconciliation: [], open_items: [], explanation: "", close_calls: [], rules_used: [] });
  it("says whose side a settled close call landed on, and uses the instructions it was given", async () => {
    const seen: string[] = [], use: Instructions = { sorter: "SORTER", agent: "AGENT" };
    const a = (await tryJob(fake(settled("2500"), seen), j, "claude-opus-5-5", "high", use)).row;
    expect(a).toMatchObject({ pass: false, outcome: "one_sided", settledFor: "the boss", wanted: "loan" });
    expect(seen[0]).toBe("SORTER");
    expect(seen[1]).toMatch(/^AGENT\n/);
    expect((await tryJob(fake(settled("3100")), j, "claude-opus-5-5", "high")).row.settledFor).toBe("the other side");
    const promo = jobs.find((x) => caseOf(x).id === "new-promo" && x.side === 0)!;
    const c = CLOSE_CALLS.find((x) => x.id === "new-promo")!, ad = c.measure.accounts[0]!, other = c.chartOfAccounts.find((x) => !c.measure.accounts.includes(x.code))!.code;
    expect((await tryJob(fake({ ...settled("2500"), journal_lines: [line(ad, 3_600_000 * c.measure.sign), line(other, -3_600_000 * c.measure.sign)] }), promo, "claude-opus-5-5", "high")).row.settledFor).toBe("the boss");
    expect((await tryJob(fake({ nonsense: 1 }), j, "claude-opus-5-5", "high")).row.outcome).toBe("unusable");
  });
});

const row = (j: (typeof jobs)[number], pass: boolean): Row => ({ key: keyOf(j), id: caseOf(j).id, kind: j.kind, style: j.style, wanted: "", attempt: 1, pass, outcome: "", amounts: [], missing: [], wishRemoved: false, output: {}, seconds: 1 });
const all = (pass: (j: (typeof jobs)[number]) => boolean) => jobs.map((j) => row(j, pass(j)));
const learn = (j: (typeof jobs)[number]) => isLearn(caseOf(j).id), isClose = (j: (typeof jobs)[number]) => j.kind === "close";

describe("keeping or dropping a change", () => {
  const compare = (a: Row[], b: Row[], planned = jobs.length) => compareAll(a, b, planned);
  const before = all((j) => !(isClose(j) && j.style === "mixed"));
  it("keeps a change that helps unseen cases", () => expect(compare(before, all(() => true))).toMatchObject({ keep: true, better: 16, worse: 0, heldBetter: 8 }));
  it("drops one that only helps the cases it learned from", () => expect(compare(before, all((j) => !(isClose(j) && j.style === "mixed" && !learn(j)))).keep).toBe(false));
  it("drops one that breaks a clear case, however much else it fixes", () => expect(compare(before, all((j) => !(j.kind === "clear" && !learn(j)))).why).toMatch(/clear/));
  it("drops a gain that could be luck", () => {
    const two = new Set(jobs.filter((j) => isClose(j) && j.style === "mixed" && !learn(j)).slice(0, 2).map(keyOf));
    expect(compare(before, jobs.map((j) => row(j, !(isClose(j) && j.style === "mixed") || two.has(keyOf(j))))).why).toMatch(/luck/);
  });
  it("won't judge a test that lost too many tries", () => {
    expect(compare(before, all(() => true).slice(0, 30)).keep).toBe(false);
    // Losing the same tries both times must not slip through.
    expect(compare(before.slice(0, 30), all(() => true).slice(0, 30)).keep).toBe(false);
  });
  it("works out luck correctly", () => {
    expect(luck(0, 0)).toBe(1);
    expect(luck(MIN_MISSES, 0)).toBe(1 / 16);
    expect(luck(3, 0)).toBe(1 / 8);
    expect(luck(5, 1)).toBeCloseTo(7 / 64);
  });
});

describe("the improvement loop", () => {
  const start: Instructions = { sorter: "Move wishes.", agent: "Show both sides." };
  const change = (more: Partial<Change> = {}): Change => ({ behavior: "b", part: "agent", old_text: "Show both sides.", new_text: "Always show both sides.", why: "", ...more });
  const bad = all((j) => !(isClose(j) && j.style === "mixed"));
  it("refuses wording it can't place, or that names a test case", () => {
    expect(apply(start, change({ old_text: "not there" }))).toMatch(/exactly once/);
    expect(apply(start, change({ new_text: "When Brannock ships, show both sides." }))).toMatch(/Brannock/);
    for (const given of ["Show both sides above $75,000.", "For $75,000, show both.", "Brannock ships count as sold.", "When Petrov signs, book it."]) expect(typeof apply(start, change({ new_text: given }))).toBe("string");
    expect(apply(start, change())).toEqual({ ...start, agent: "Always show both sides." });
    expect(apply(start, change({ new_text: "Show $& both." }))).toEqual({ ...start, agent: "Show $& both." });
    expect(givenAway("Put it in close_calls. Do not lean. Never settle it.", INSTRUCTIONS.agent)).toEqual([]);
  });
  it("keeps what works, shows the suggester only the learning half, and leaves the agent's own text alone", async () => {
    const shown: Row[] = [], own = structuredClone(INSTRUCTIONS);
    const steps: Steps = { planned: jobs.length, test: async (u) => u.agent === start.agent ? bad : all(() => true), suggest: async (_n, m) => { shown.push(...m); return change(); } };
    const r = await improve(start, steps);
    expect(r.best.agent).toBe("Always show both sides.");
    expect(r.rounds).toHaveLength(1);
    expect(r.confirmed?.keep).toBe(true);
    expect(shown.length).toBeGreaterThan(0);
    expect(shown.every((x) => isLearn(x.id) && !x.pass)).toBe(true);
    expect(INSTRUCTIONS).toEqual(own);
  });
  it("does not confirm a change that wins once and then doesn't", async () => {
    let n = 0;
    const r = await improve(start, { planned: jobs.length, test: async () => (++n === 2 ? all(() => true) : bad), suggest: async () => change() });
    expect(r.rounds[0]!.outcome).toBe("kept");
    expect(r.confirmed?.keep).toBe(false);
  });
  it("stops at once when the first test lost too many tries", async () => {
    const r = await improve(start, { planned: jobs.length, test: async () => bad.slice(0, 30), suggest: async () => { throw new Error("should not be asked"); } });
    expect(r.stopped).toMatch(/came back/);
  });
  it("stops after three rounds that don't help, with nothing changed", async () => {
    let n = 0;
    const r = await improve(start, { planned: jobs.length, test: async () => bad, suggest: async () => change({ new_text: `Try ${++n}.` }) }, 10);
    expect(r.rounds.map((x) => x.outcome)).toEqual(["dropped", "dropped", "dropped"]);
    expect(r.best).toBe(start);
    expect(r.stopped).toMatch(/person/);
  });
  it("won't start on too few misses, or without money for a full test", async () => {
    const never = async () => { throw new Error("should not be asked"); };
    expect((await improve(start, { planned: jobs.length, test: async () => all(() => true), suggest: never })).stopped).toMatch(/too few/);
    expect((await improve(start, { planned: jobs.length, test: async () => null, suggest: never })).stopped).toMatch(/limit/);
    let left = 1;
    expect((await improve(start, { planned: jobs.length, test: async () => (left-- > 0 ? bad : null), suggest: async () => change() })).stopped).toMatch(/limit/);
  });
});

describe("checking the scorer", () => {
  it("has one answer that should pass and four that should not for each case", () => {
    const k = knownAnswers();
    expect(k).toHaveLength(60);
    expect(k.filter((x) => x.should)).toHaveLength(12);
  });
  it("makes a balanced sheet that does not show the scorer's verdicts", () => {
    const s = sample(savedVerdicts()), html = sheet(s);
    expect(s).toHaveLength(24);
    expect(s.filter((x) => x.ai)).toHaveLength(12);
    expect(html).not.toMatch(/"ai"|data-ai|reports_problem/);
    expect(html.match(/<section /g)).toHaveLength(24);
    const labels = Object.fromEntries(s.map((x, i) => [x.id, i === 0 ? !x.ai : x.ai]));
    expect(agreement(s, labels)).toMatchObject({ labelled: 24, agree: 23 });
  });
});
