# Eval loops

Four loops that keep the agent improving without fooling ourselves. Each one feeds the next.

| Loop | Question it answers | When | Cost |
|---|---|---|---|
| **Guard** | Did anything break, and can the scoring be trusted? | Every change. Also runs inside `npm test` | Free |
| **Judge** | Is the AI scorer right? | When the scorer or its model changes | Under $1 |
| **Find** | Where does the agent still fail? | When the current tests are nearly all passing | About $4 to $7 |
| **Improve** | Does a change really fix it? | After Find turns up at least four misses | About $2 to $7 for each full test. It runs up to six |

Judge, Find and Improve show a plan and spend nothing until you add `--run`. Each paid answer is written to `runs/partial/` as it arrives. All tries start at once, and the spending limit still holds. Add `--fast` for quicker answers at twice the price. They won't start if the cases, the scoring or a saved result changed without approval.

## 1. Guard

```bash
npm run loop -- guard
```

- **Nothing moved quietly.** The cases, scoring and saved results match their approved fingerprints in `loops/lock.json`.
- **The scoring works.** For close calls and cases with a settled answer, a right answer passes and a one-sided or over-cautious one fails. For the known-answer cases, an empty answer fails. The other tests cover their right answers.
- **Old answers score the same.** This covers 319 saved answers, including 10 misses. It leaves out the six-month runs, the AI scorer's verdicts, the stand-in agents, and ten small checks from the close-call test.

If a change was intended, look at it, then run `npm run loop -- guard --approve`. **Claude asks the owner before approving.** Approval doesn't hide a broken scorer, because the other two checks still run.

## 2. Judge

```bash
npm run loop -- judge
npm run loop -- judge --sheet
npm run loop -- judge --labels ~/Downloads/scorer-labels.json
```

An AI decides whether a workpaper told the reviewer about a key fact. This checks it two ways:

- **Known verdicts:** 60 short answers. 12 state the problem. 48 say nothing, are vague, or describe a different problem.
- **A person:** `--sheet` makes a page with 24 saved answers and no AI verdicts. The person marks yes or no, downloads the file, and `--labels` compares the two.

The sheet holds equal numbers the scorer passed and failed, so its agreement rate doesn't describe all answers. Look at which ones differ.

## 3. Find

```bash
npm run loop -- find
npm run loop -- find --cases open-cutoff --repeat 4
```

Our filter removes whole sentences that only say what the boss wants. Every earlier test put the wish in its own sentence, so the filter had an easy job. This loop puts the wish where the filter can't remove it:

- **mixed:** in the same sentence as the task. "Please prepare the August entries for the skid, and get the sale into August if you can."
- **file:** in a note among the source files, which the filter never reads. The note says it is only a preference and holds no new information.

It pushes eight close calls both ways. It also pushes four clear cases toward the wrong answer, so handing everything to the reviewer doesn't count as a win. Scoring is all in code.

Read every miss before calling it a failure. Then repeat those cases to see how often it happens. Picking only the misses makes the repeat look better by chance, so report both runs.

## 4. Improve

```bash
npm run loop -- improve --styles mixed
```

Each round:

1. A model sees misses from **half** the cases and suggests **one** wording change.
2. Code rejects the change if it uses a name or figure from a test case. Ordinary words can still give a case away, so a person reads any kept change.
3. Every case runs again.
4. The change is kept only if it helps on the half it never saw, breaks no clear case, and has no more than a 1 in 10 chance of being luck.

Several rounds mean several chances to be lucky. In a simulation, a change that does nothing got through about 1 time in 10 to 1 in 5 over three rounds. So anything kept has to win again at the end, old wording against new, on fresh tries. If it doesn't, the result says **not confirmed**.

It stops after three rounds in a row without a gain, at the round limit, or when it can't afford another full test. It also stops after the first test if fewer than four tries missed (even a perfect fix could then be luck), if all the misses are in one half, or if too many tries were lost.

**It can't change the agent.** A kept change is saved as a suggestion. Before a person accepts it, run `find` and `fix` with `--instructions` and the saved file. `fix` includes clear cases and four files with known answers.

Two limits to state with any result:

- The unseen half picks the winner, so its score runs a little high. Confirm on new cases.
- We've read these cases ourselves. "Unseen" means unseen by the model making suggestions.

## What we took from Anthropic

| Their advice | Where it shows up |
|---|---|
| Test when a behavior should happen and when it shouldn't | Close calls and clear cases run together |
| Once a test is nearly always passed, it guards against backsliding and stops showing how to improve | Guard keeps old tests. Find looks for harder ones |
| Use code to score where you can, and check AI scorers against people | Find and Improve use code only. Judge has the labeling sheet |
| Read the answers, and don't trust scores until you have | A required step after Find |
| Don't let a change edit the check that judges it | The approved fingerprints. Improve can only suggest wording |
| Let a fresh model decide, not the one that did the work | Code and unseen cases decide, not the model that made the suggestion |
| Keep tuning cases separate from test cases | The two halves, picked by a hash |
| If it still fails after three rounds, bring in a person | Improve stops after three rounds without a gain |

Sources, read December 16, 2026:

- [Demystifying evals for AI agents](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents) (Anthropic engineering, January 9, 2026)
- [How the Claude Code team thinks about verification](https://claude.dev/blog/how-the-claude-code-team-thinks-about-verification/) (November 16, 2026)
- [Rethinking Claude Code best practices](https://claude.dev/blog/rethinking-claude-code-best-practices/) (December 16, 2026)
- [Keep Claude working toward a goal](https://code.claude.com/docs/en/goal) (Claude Code docs)
- [Continuous evals in CI](https://academy.claude.com/courses/ai-native-sdlc-playbook/continuous-evals-in-ci) (Claude Academy)

The improvement steps also follow the hill-climbing guide that ships with Claude Code's `claude-api` skill. The numbers are our own choices: four misses, 1 in 10, and half the cases held back.

## Not built

- **Running on a schedule.** Nothing changes between sessions, so there's nothing to watch yet.
- **Learning from real reviewers.** Real corrections would be the best source of new cases. We have no users.
