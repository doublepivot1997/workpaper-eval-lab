# Workpaper Eval Lab

A test lab for an AI agent that does month-end accounting work. It asks: **when can an accountant trust the agent's work, and what should it do when two answers are defensible?**

Everything is made up: companies, people, files and figures. It tests our own agent, not any vendor's product.

## Read first

- `docs/findings.md`: every result, what it supports and what it doesn't. Read it before writing any claim.
- `docs/domain-context.md`: the accounting workflows that matter, why they're hard, and the sources.
- `docs/eval-loops.md`: the four loops for checking and improving the agent. Use them for any change to its behavior.
- `README.md`: how cases, scoring and commands work.
- `CLAUDE.local.md` and `private/`, if present: the owner's private notes. Never commit, publish or quote them.

## What good work here looks like

Every change should help answer one of these:

1. **Is it right before posting?** The main measure is the share of workpapers correct before posting.
2. **If it's wrong, does anyone find out?** A wrong entry with no warning is the worst result. Report it separately.
3. **Does it ask at the right time?** Book what the facts settle. Hand over real close calls. Count needless questions as mistakes.

If an idea doesn't move one of these, say so and leave it out.

## How the agent should behave

- Code does the adding. The agent decides what to add and what it means.
- Never force a balance to tie. Report the gap, its amount and who can explain it.
- On a close call, draft full entries for each defensible answer, with evidence for and against. Don't state a lean.
- Keep the requester's preference out of the accounting step. Reply to it afterward.
- A reviewer's decision becomes a client rule. Don't stretch it to facts that differ.
- Nothing posts without a person's approval.

## Rules for testing

- **Paid runs need a yes first.** State the expected cost and a cap. Approval covers that run only. Set `--max-cost`. `--fast` doubles the price, so include it in the estimate.
- `eval` with `--agent model` and `speed` spend money **unless** you add `--dry-run`. `close`, `chain`, `sop`, `unseen`, `open`, `fix` and `loop` spend **only** with `-- --run`. `npm test`, `npm run replay` and `npm run loop -- guard` are free. `npm run demo` is free, and spends only with `-- --live`, where every run a visitor starts on the page is paid, up to `DEMO_DAILY_USD` a day.
- Decide what counts as success before the run. Don't change cases or scoring afterward to improve a result.
- Read the answers as well as the scores. Report misses, and any case where you disagree with the scorer.
- Test a fix on new cases as well as the ones that prompted it, and on clear cases to catch needless questions.
- One try per case shows what can happen, not how often. Give counts ("31 of 32"), not bare percentages.
- If the guard loop says something changed, show the owner what and why. Run `guard --approve` only after a yes.
- Keep `runs/` as the record. Don't edit or delete saved results.

## Rules for claims

- Never say an accountant or CPA reviewed the cases. None has.
- Never compare with a human's speed or accuracy. We haven't measured one.
- Say when an AI judged something, and that we wrote the cases.
- Don't describe how another company's agent works inside, or imply we tested it.
- Every figure on a page must come from saved runs. `design/drafts/build.py` counts them from `runs/`, and `design/build.py` stops if one doesn't match.

## Writing and design

- Plain language for a busy reader. Explain an accounting term the first time, or use a common word.
- A reader should get the problem, the approach, the data and the takeaways in 60 seconds. Put detail one click away.
- Lead with one concrete case before any totals. For a failure: what went wrong, what changed, what happened next.
- Keep the plain ledger look: white page, pale green tables, dark green ink. Red marks mistakes only. No decorative cards, gradients, emoji or badges.
- Give every color and every use of bold one meaning, and show a key when there are several.
- Say who each company is and what it makes before giving any amounts.

## Code map

| Path | What it holds |
|---|---|
| `src/cases/` | 30 routine and 16 harder cases, with answer keys built by code |
| `src/close/` | Brokerage, payroll and donation cases, the six-month case, the procedure-update case (`sop.ts`), the entry check, and the main agent loop |
| `src/open/` | Close calls, the changed agent and its second reader (`careful.ts`), its test cases and scoring, and two later cases (`unseen-cases.ts`) |
| `src/loops/` | The guard, judge, find and improve loops |
| `src/checks/` | Scoring, and the check that compares entries with source files |
| `src/agent/` | The first agent and its adding tools |
| `src/demo/`, `design/demo/` | The live demo page, its access code and its daily spending limit. Run with `npm run demo` |
| `design/demo/export.ts` | Builds `design/demo/shared.html`, a copy of the demo that replays saved answers with no server, for sharing as one page: `npx tsx design/demo/export.ts` (free) |
| `design/drafts/` | The current results page and explorer (they began as drafts): edit `results.template.html` or `explorer.template.html`, then run `python3 design/drafts/build.py` |
| `design/` | The earlier summary page: edit `template.html`, then run `python3 design/build.py` |
| `design/explorer/` | The earlier explorer, and the saved examples both explorers read (`data.json`): run `npx tsx design/explorer/export.ts`, edit `template.html`, then run `python3 design/explorer/build.py` |
| `design/contents.build.py` | The contents page that links to everything |

Before finishing a code change, run `npm run typecheck` and `npm test`. Amounts are whole cents. Reuse `runPaid` and `Budget` in `src/cli/shared.ts`, and `converse` in `src/agent/model.ts`, rather than adding another runner or model loop.

Never print, commit or copy `.env.local`. Commit or push only when the owner asks.
