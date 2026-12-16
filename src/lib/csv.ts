/** Minimal CSV reader for the case files, which have no quoted cells. Rows that do not match the header are skipped. */
export interface Table {
  columns: string[];
  rows: Record<string, string>[];
}

export function parseCsv(text: string): Table {
  const [head, ...lines] = text.split("\n").map((l) => l.split(","));
  const columns = head ?? [];
  return { columns, rows: lines.filter((l) => l.length === columns.length).map((l) => Object.fromEntries(columns.map((c, i) => [c, l[i]!]))) };
}

/** "-1234.50" -> -123450. Returns null for anything that is not a plain amount. */
export function amountToCents(s: string): number | null {
  const m = s.match(/^(-?)(\d+)\.(\d{2})$/);
  return m ? (m[1] ? -1 : 1) * (Number(m[2]) * 100 + Number(m[3])) : null;
}
