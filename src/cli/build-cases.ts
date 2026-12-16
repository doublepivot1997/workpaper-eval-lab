/**
 * Write the case set to disk so anyone can read the files the agent sees.
 *
 *   npm run cases
 *
 * Output: cases/<case-id>/case.json (answer key and validation note), plus each source file and the procedure.
 */
import fs from "node:fs";
import path from "node:path";
import { CASES as CORE } from "../cases/catalog";
import { HARD_CASES } from "../cases/hard";

const CASES = [...CORE, ...HARD_CASES];

const root = path.join(import.meta.dirname, "..", "..", "cases");
fs.rmSync(root, { recursive: true, force: true });

for (const c of CASES) {
  const dir = path.join(root, c.id);
  fs.mkdirSync(path.join(dir, "files"), { recursive: true });
  for (const d of c.documents) fs.writeFileSync(path.join(dir, "files", d.name), d.content + "\n");
  fs.writeFileSync(path.join(dir, "procedure.txt"), c.sop + "\n");
  const { documents: _documents, sop: _sop, chartOfAccounts: _chart, ...rest } = c;
  fs.writeFileSync(path.join(dir, "case.json"), JSON.stringify(rest, null, 2) + "\n");
}

const index = CASES.map((c) => ({ id: c.id, workpaper: c.workpaper, title: c.title, period: c.period, difficulty: c.difficulty, expected: c.expected.decision, validation: c.validation.status }));
fs.writeFileSync(path.join(root, "index.json"), JSON.stringify(index, null, 2) + "\n");

const count = (f: (c: (typeof CASES)[number]) => boolean) => CASES.filter(f).length;
console.log(`Wrote ${CASES.length} cases to cases/ (${CORE.length} core, ${HARD_CASES.length} hard)`);
console.log(`  expected: post ${count((c) => c.expected.decision === "post")}, ask ${count((c) => c.expected.decision === "ask")}, flag ${count((c) => c.expected.decision === "flag")}`);
console.log(`  answer keys: source-validated ${count((c) => c.validation.status === "source-validated")}, derived ${count((c) => c.validation.status === "derived")}, judgment ${count((c) => c.validation.status === "judgment")}`);
