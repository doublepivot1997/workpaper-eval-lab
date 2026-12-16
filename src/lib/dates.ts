/** Date helpers. Dates are "YYYY-MM-DD" strings and periods are "YYYY-MM" strings, always UTC. */

export function toDate(d: string): Date {
  const t = new Date(`${d}T00:00:00Z`);
  if (Number.isNaN(t.getTime())) throw new Error(`Bad date: ${d}`);
  return t;
}

export function fromDate(t: Date): string {
  return t.toISOString().slice(0, 10);
}

export function addDays(d: string, n: number): string {
  const t = toDate(d);
  t.setUTCDate(t.getUTCDate() + n);
  return fromDate(t);
}

export function daysBetween(a: string, b: string): number {
  return Math.round((toDate(b).getTime() - toDate(a).getTime()) / 86_400_000);
}

export function periodOf(d: string): string {
  return d.slice(0, 7);
}

export function dayOf(d: string): number {
  return Number(d.slice(8, 10));
}

export function addMonths(period: string, n: number): string {
  const [y, m] = period.split("-").map(Number) as [number, number];
  const idx = y * 12 + (m - 1) + n;
  return `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, "0")}`;
}

export function firstDay(period: string): string {
  return `${period}-01`;
}

export function lastDay(period: string): string {
  return addDays(firstDay(addMonths(period, 1)), -1);
}

/** Same day-of-month n months later. Only used with days 1-28, so no clamping is needed. */
export function addMonthsToDate(d: string, n: number): string {
  if (dayOf(d) > 28) throw new Error(`addMonthsToDate only supports days 1-28, got ${d}`);
  return `${addMonths(periodOf(d), n)}-${d.slice(8, 10)}`;
}

export function isWeekend(d: string): boolean {
  const dow = toDate(d).getUTCDay();
  return dow === 0 || dow === 6;
}

/** The next weekday strictly after d. Bank holidays are ignored in this synthetic data. */
export function nextBusinessDay(d: string): string {
  let n = addDays(d, 1);
  while (isWeekend(n)) n = addDays(n, 1);
  return n;
}

/** Count of weekdays after `from` up to and including `to`. */
export function businessDaysBetween(from: string, to: string): number {
  let n = 0;
  for (let d = addDays(from, 1); d <= to; d = addDays(d, 1)) if (!isWeekend(d)) n++;
  return n;
}
