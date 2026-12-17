import fs from "node:fs";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import type { Speed } from "../agent/model";

export const root = path.join(import.meta.dirname, "..", "..");

/** How many times the API asked us to slow down. Waiting makes answers look slower than they are, so runs report it. */
export let slowDowns = 0;

type Fetch = (url: string | URL | Request, init?: RequestInit) => Promise<Response>;
/**
 * Waits as long as the API asks, then tries again, for up to five minutes. The SDK gives up after a set number of tries,
 * which would lose answers when many tries share a limit: the ones at the back are refused until the front ones finish.
 */
export function patient(send: Fetch, sleep = (ms: number) => new Promise<void>((go) => setTimeout(go, ms)), longest = 300_000): Fetch {
  return async (url, init) => {
    for (let waited = 0, next = 1000; ; next = Math.min(next * 2, 15_000)) {
      const r = await send(url, init);
      if (r.status !== 429) return r;
      slowDowns++;
      const asked = Number(r.headers.get("retry-after-ms") ?? NaN) || Number(r.headers.get("retry-after") ?? NaN) * 1000;
      const ms = Math.round((asked > 0 ? asked : next) * (1 + Math.random() / 4)); // spread out, so they don't all return together
      if (waited + ms > longest || init?.signal?.aborted) {
        const headers = new Headers(r.headers);
        headers.set("x-should-retry", "false"); // we already waited, so the SDK shouldn't start over
        return new Response(r.body, { status: r.status, statusText: r.statusText, headers });
      }
      await r.body?.cancel();
      await sleep(ms);
      waited += ms;
    }
  };
}

export function apiClient(): Anthropic {
  const env = path.join(root, ".env.local");
  if (fs.existsSync(env)) process.loadEnvFile(env);
  const client = new Anthropic({ maxRetries: 6, fetch: patient(fetch) });
  if (!client.apiKey) throw new Error("No API key found. Put ANTHROPIC_API_KEY=... in .env.local. Nothing was run.");
  return client;
}

/** A bad key or a bad request will fail every time, so the run should stop instead of trying the rest. */
export const isFatal = (e: unknown) => e instanceof Anthropic.APIError && [400, 401, 403, 404].includes(e.status ?? 0);

/** Money for one try: pay it as each bill arrives. */
export interface Slot { readonly paid: number; pay(usd: number): void; done(): void }

/**
 * A spending limit that holds when many tries run at once. Each try sets aside its high estimate before it starts, so
 * tries in progress count against the limit. If a try costs more than its estimate, later estimates rise by as much.
 * A try already running is never cut off, so a run can still pass the limit by whatever the running tries exceed theirs.
 */
export class Budget {
  spent = 0;
  private held = 0;
  private running = 0;
  private stretch = 1;
  private waiting: (() => void)[] = [];
  constructor(readonly limit: number) {
    if (!(limit > 0)) throw new Error("The spending limit must be above zero.");
  }

  /** Waits while other tries hold the money. Returns null once there isn't enough left for this one. */
  async reserve(estimate: number): Promise<Slot | null> {
    if (!(estimate > 0)) throw new Error("Every paid try needs an estimate above zero."); // also catches NaN
    for (;;) {
      const need = estimate * this.stretch;
      if (this.spent + this.held + need <= this.limit + 1e-9) return this.open(estimate, need);
      if (!this.running) return null;
      await new Promise<void>((go) => this.waiting.push(go));
    }
  }

  private open(estimate: number, need: number): Slot {
    const budget = this;
    let paid = 0, mine = need, open = true;
    this.held += need;
    this.running++;
    return {
      get paid() { return paid; },
      pay(usd) {
        if (!(usd >= 0)) throw new Error("A cost could not be worked out, so the spending limit can't be kept.");
        paid += usd;
        budget.spent += usd;
        const less = Math.min(mine, usd);
        mine -= less;
        budget.held -= less;
      },
      done() {
        if (!open) return;
        open = false;
        budget.held -= mine;
        budget.running--;
        budget.stretch = Math.max(budget.stretch, paid / estimate);
        for (const go of budget.waiting.splice(0)) go();
      },
    };
  }
}

export interface Paid<T> {
  atOnce: number;
  budget: Budget;
  /** A high estimate for one try, in dollars. */
  estimate: (job: T) => number;
  one: (job: T, slot: Slot) => Promise<void>;
  /** Called for a try that never started because the money ran out. */
  skipped: (job: T) => void;
}

/** Runs paid tries side by side, starting them in order. Returns the error that stopped it, if one did. */
export async function runPaid<T>(jobs: T[], { atOnce, budget, estimate, one, skipped }: Paid<T>): Promise<unknown> {
  const queue = [...jobs];
  let stopped: unknown;
  await Promise.all(Array.from({ length: Math.min(atOnce, jobs.length) }, async () => {
    for (let j = queue.shift(); j !== undefined && !stopped; j = queue.shift()) {
      let slot: Slot | null = null;
      try {
        slot = await budget.reserve(estimate(j));
        if (stopped) return;
        if (slot) await one(j, slot);
        else skipped(j);
      } catch (e) {
        stopped ??= e;
      } finally {
        slot?.done();
      }
    }
  }));
  return stopped;
}

/** How many tries can start straight away under a limit. Shown in the plan, so a low limit doesn't quietly slow a run. */
export function canStart(estimates: number[], limit: number, atOnce: number): number {
  let sum = 0, n = 0;
  for (const e of estimates) if (n < atOnce && (sum += e) <= limit + 1e-9) n++; else break;
  return n;
}

/** The options every paid test command shares. */
export const PAID_OPTIONS = {
  concurrency: { type: "string", default: "all" },
  fast: { type: "boolean", default: false },
} as const;
export function atOnceOf(text: string): number {
  if (text === "all") return Infinity;
  const n = Number(text);
  if (!Number.isInteger(n) || n < 1) throw new Error(`--concurrency must be "all" or a whole number, not "${text}".`);
  return n;
}
export const speedOf = (fast: boolean | undefined): Speed => (fast ? "fast" : "standard");
/** Fast mode costs twice as much. */
export const speedPrice = (speed: Speed) => (speed === "fast" ? 2 : 1);

export function planLine(estimates: number[], limit: number, atOnce: number, speed: Speed): string {
  const n = canStart(estimates, limit, atOnce);
  return `Running ${n === estimates.length ? "all" : n} at once${speed === "fast" ? ", in fast mode at twice the price" : ""}.${n < Math.min(atOnce, estimates.length) ? ` The other ${estimates.length - n} wait for money to free up under the $${limit.toFixed(2)} limit.` : ""}${n === 0 ? " The limit is too low for even one try." : ""}`;
}

/** What to say, and save, about how long a run took. */
export function stopwatch() {
  const started = performance.now();
  return () => {
    const wallSeconds = Number(((performance.now() - started) / 1000).toFixed(1));
    return { wallSeconds, slowDowns, text: `Finished in ${wallSeconds}s.${slowDowns ? ` The API asked us to slow down ${slowDowns} time(s), so some answer times include waiting.` : ""}` };
  };
}

/** Instructions saved by the improvement loop. Anything else is refused, so a wrong file can't quietly blank the agent's rules. */
export function readInstructions(file: string): { sorter: string; agent: string } {
  const x = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!x || [x.sorter, x.agent].some((t) => typeof t !== "string" || !t.trim())) throw new Error(`${file} does not hold the two instruction texts.`);
  return { sorter: x.sorter, agent: x.agent };
}

export function dollarsOf(text: string): number {
  const n = Number(text);
  if (!(n > 0)) throw new Error(`--max-cost must be a plain number above zero, not "${text}".`);
  return n;
}

/** Saves files under runs/<kind>/<time>/ and returns that folder. */
export function saveFiles(kind: string, files: Record<string, unknown>): string {
  const dir = path.join(root, "runs", kind, new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19));
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, data] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), JSON.stringify(data, null, 2) + "\n");
  return path.relative(root, dir);
}
export const saveRun = (kind: string, data: unknown) => saveFiles(kind, { "results.json": data });
