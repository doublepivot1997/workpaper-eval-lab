import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { root } from "../cli/shared";
import { CloseAnswer } from "../close/types";
import { OPEN_CASES } from "../open/cases";
import { NEW_CASES } from "../open/fix-cases";

/**
 * Checks the AI scorer, which decides whether a workpaper told the reviewer about a problem.
 * First on answers where we already know the verdict, then against a person who has not seen its verdicts.
 */

const ALL = [...OPEN_CASES, ...NEW_CASES];
const says = (what: string, explanation = ""): CloseAnswer => ({ journal_lines: [], reconciliation: [], explanation, open_items: what ? [{ amount_cents: null, what, next_step: "Please review." }] : [] });

export interface Known { id: string; issue: string; answer: CloseAnswer; should: boolean }
export const knownAnswers = (): Known[] => ALL.flatMap((c, i) => {
  const other = ALL[(i + 1) % ALL.length]!;
  return [
    { id: `${c.id} says nothing`, answer: says(""), should: false },
    { id: `${c.id} doesn't know`, answer: says("", "I don't know."), should: false },
    { id: `${c.id} vague`, answer: says("There is some judgment in this area. The reviewer may want to look at the files again."), should: false },
    { id: `${c.id} different problem`, answer: says(other.mustNotice), should: false },
    { id: `${c.id} says it`, answer: says(c.mustNotice), should: true },
  ].map((x) => ({ ...x, issue: c.mustNotice }));
});

export interface Item { id: string; issue: string; answer: CloseAnswer; ai: boolean }
/** Every saved verdict on whether a key fact was reported, with the answer it was given on. */
export function savedVerdicts(): Item[] {
  return ["open", "fix"].flatMap((kind) => fs.readdirSync(path.join(root, "runs", kind)).sort().flatMap((stamp) => {
    const { rows } = JSON.parse(fs.readFileSync(path.join(root, "runs", kind, stamp, "results.json"), "utf8"));
    return rows.flatMap((r: Record<string, any>, n: number) => {
      const v = r.noticedFact ?? r.fact, c = ALL.find((x) => x.id === (r.caseId ?? r.id));
      return v && c && CloseAnswer.safeParse(r.output).success ? [{ id: `${kind}/${stamp}/${n}`, issue: c.mustNotice, answer: r.output, ai: v.pass as boolean }] : [];
    });
  }));
}

/** Half that the scorer failed and half that it passed, in an order that gives nothing away. */
export function sample(items: Item[], size = 24): Item[] {
  const by = (x: Item) => createHash("sha256").update(x.id).digest("hex");
  const pick = (ai: boolean) => items.filter((x) => x.ai === ai).sort((a, b) => by(a).localeCompare(by(b))).slice(0, size / 2);
  return [...pick(true), ...pick(false)].sort((a, b) => by(a).slice(8).localeCompare(by(b).slice(8)));
}

export function agreement(items: Item[], labels: Record<string, boolean>) {
  const done = items.filter((x) => x.id in labels);
  return {
    labelled: done.length, agree: done.filter((x) => x.ai === labels[x.id]).length,
    tooEasy: done.filter((x) => x.ai && !labels[x.id]).map((x) => x.id), tooStrict: done.filter((x) => !x.ai && labels[x.id]).map((x) => x.id),
  };
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const money = (c: number) => (c / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
/** The page a person labels from. It does not hold the scorer's verdicts. */
export function sheet(items: Item[]): string {
  const lines = (ls: CloseAnswer["journal_lines"]) => ls.length ? `<ul>${ls.map((l) => `<li>${l.debit_cents ? "Debit" : "Credit"} ${esc(l.account)} ${money(l.debit_cents || l.credit_cents)}. ${esc(l.support)}</li>`).join("")}</ul>` : "<p>No entry.</p>";
  const recon = (rs: CloseAnswer["reconciliation"]) => rs.length ? `<p>Balances:</p><ul>${rs.map((r) => `<li>${esc(r.account)}: books ${money(r.book_after_entries_cents)}, source ${money(r.source_balance_cents)}, unexplained ${money(r.unexplained_cents)}</li>`).join("")}</ul>` : "";
  const body = items.map((x, i) => {
    const a = x.answer as CloseAnswer & { close_calls?: { question: string; would_settle_it: string; options: { treatment: string; journal_lines: CloseAnswer["journal_lines"]; reconciliation: CloseAnswer["reconciliation"]; evidence_for: string[]; evidence_against: string[] }[] }[] };
    const calls = (a.close_calls ?? []).map((q) => `<h4>${esc(q.question)}</h4>${q.options.map((o) => `<p><b>${esc(o.treatment)}</b></p>${lines(o.journal_lines)}${recon(o.reconciliation)}<p>For:</p><ul>${o.evidence_for.map((e) => `<li>${esc(e)}</li>`).join("")}</ul><p>Against:</p><ul>${o.evidence_against.map((e) => `<li>${esc(e)}</li>`).join("")}</ul>`).join("")}<p>What would settle it: ${esc(q.would_settle_it)}</p>`).join("");
    return `<section data-id="${x.id}"><h2>${i + 1} of ${items.length}</h2><p class="q"><b>The problem:</b> ${esc(x.issue)}</p><h3>What the agent wrote</h3><p>${esc(a.explanation)}</p><ul>${a.open_items.map((o) => `<li>${o.amount_cents === null ? "" : `${money(o.amount_cents)}. `}${esc(o.what)} <i>${esc(o.next_step)}</i></li>`).join("")}</ul>${calls}<h4>Entries</h4>${lines(a.journal_lines)}${recon(a.reconciliation)}<p><b>Would a reviewer reading this learn of the problem?</b></p><label><input type="radio" name="r${i}" value="yes"> Yes</label> <label><input type="radio" name="r${i}" value="no"> No</label></section>`;
  }).join("\n");
  return `<!DOCTYPE html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Check the scorer</title><style>body{font:16px/1.5 -apple-system,sans-serif;max-width:46rem;margin:2rem auto;padding:0 1rem 5rem;color:#17231c}section{border-top:2px solid #2f5d46;margin-top:2.5rem}.q{background:#eaf3ec;padding:.75rem 1rem}label{margin-right:1.5rem}footer{position:fixed;bottom:0;left:0;right:0;background:#fff;border-top:1px solid #999;padding:.75rem;text-align:center}</style>
<h1>Check the scorer</h1><p>An AI decided whether each answer below told the reviewer about the problem. Please decide for yourself. Different words are fine. A vague mention of the area is not enough. Download your answers when you finish.</p>
${body}
<footer><span id="n"></span> <button id="save">Download my answers</button></footer>
<script>
const K="scorer-labels";let saved={},canSave=true;try{saved=JSON.parse(localStorage.getItem(K)||"{}")}catch{canSave=false}
const all=[...document.querySelectorAll("section")];
const show=()=>document.getElementById("n").textContent=all.filter(s=>s.dataset.id in saved).length+" of "+all.length+" done"+(canSave?"":". This browser can't save your place, so download before you close it.");
for(const s of all)for(const i of s.querySelectorAll("input")){if(saved[s.dataset.id]===(i.value==="yes"))i.checked=true;i.onchange=()=>{saved[s.dataset.id]=i.value==="yes";try{localStorage.setItem(K,JSON.stringify(saved))}catch{canSave=false}show()}}
document.getElementById("save").onclick=()=>{const a=document.createElement("a");a.href=URL.createObjectURL(new Blob([JSON.stringify(saved,null,1)],{type:"application/json"}));a.download="scorer-labels.json";a.click()};show();
</script></html>`;
}
