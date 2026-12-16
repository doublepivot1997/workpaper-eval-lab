# Accounting context

What this lab should stay close to, and why. Public sources, read December 14 and 15, 2026. Check a source again before quoting it.

## The job

A client's files arrive: statements, registers, exports and emails. Someone prepares a **workpaper** (the support for a number), drafts the **journal entry** (the change to the books), and **reconciles** the balance (explains any difference from an outside source). A second person reviews it before it posts. Next month starts from this month's workpaper.

## Hard workflows, hardest first

This ranking is our inference from what [Truewind](https://www.truewind.ai), an AI accounting company, has published. It doesn't publish error rates by workflow.

| Workflow | Why it's hard | What we have |
|---|---|---|
| Brokerage statements | Layouts vary; trades, fees and gains mix | 4 cases and the six-month case |
| Not forcing a tie | Clean output can hide a made-up number | Scored on every brokerage, payroll and donation case |
| Donations | Several sources; restrictions sit in emails | 4 cases |
| Payroll | Pay periods cross month-end; voids and late changes | 4 cases |
| Rolling a workpaper forward | Corrections must carry over; written procedures go stale | Six-month case only |
| Mapping accounts and entities | A balance can tie with the wrong department or entity | Little coverage |
| Card and marketplace payouts | Volume, duplicate exports, refunds, timing | 21 payout cases |
| Matching deposits to invoices | Short, bundled and partial payments | Not covered |
| Prepaid bills | Cancelled contracts, schedules that drift from the ledger | 25 prepaid cases |

## Evidence worth knowing

- **Forcing a tie is a real failure.** Truewind's CEO described an agent that plugged a transaction to make a brokerage reconciliation tie. Told not to, it used unrealized gain or loss instead. ([Stanford field notes](https://www.truewind.ai/blog/truewind-visits-stanford-gsb-agentic-ai-in-accounting-field-notes), May 18, 2026)
- **Reviewers redo work they can't defend.** The same post says accountants redid the agent's work line by line, and that unclear lines should go to a person.
- **Stale written procedures break next month.** Truewind calls them the most common cause of rollforward errors. ([Prompting guide](https://www.truewind.ai/blog/how-to-prompt-workpaper-agent), October 1, 2026)
- **Errors compound.** In AccountingBench, models started within 1% of the CPA's books and later drifted by more than 15%. Those models are now old. ([Penrose](https://accounting.penrose.com/), 2025)
- **The hard part is choosing the right basis.** In APEX-Accounting, most of the failures reviewed were reasoning mistakes, often made after finding the right documents. ([Paper](https://arxiv.org/abs/2607.27189), July 2026)
- **Asking is a weak spot.** On one set of database tasks, a model passed 91% with full information and 38% when it had to ask. This wasn't accounting work. ([HiL-Bench](https://arxiv.org/html/2604.09408v2))

## What makes a case worth adding

- Difficulty comes from evidence, timing or authority. Long files and buried numbers alone rarely beat current models.
- The procedure describes a normal month. It doesn't name the trap.
- Stopping isn't an easy way out. The agent must book what the files support.
- It has one right answer, or it's marked as a close call with evidence on each side.
- Someone who hasn't seen the answer solves it from the files before any paid run.
