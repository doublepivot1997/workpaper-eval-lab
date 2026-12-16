/** Writes what the page needs from the six-month case: statements, letter, procedure and the true books. */
import fs from "node:fs";
import { CHAIN, CHAIN_PROCEDURE } from "../src/close/chain";
fs.writeFileSync(process.argv[2]!, JSON.stringify({ procedure: CHAIN_PROCEDURE, months: CHAIN.months.map((m) => ({ period: m.period, statement: m.statement.pages.join("\n\n"), mail: m.mail?.pages.join("\n"), truth: m.truth, cash: m.source.cash, lots: m.truthLots })) }));
