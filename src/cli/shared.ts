import fs from "node:fs";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";

export const root = path.join(import.meta.dirname, "..", "..");

export function apiClient(): Anthropic {
  const env = path.join(root, ".env.local");
  if (fs.existsSync(env)) process.loadEnvFile(env);
  return new Anthropic({ maxRetries: 6 });
}

/** A bad key or a bad request will fail every time, so the run should stop instead of trying the rest. */
export const isFatal = (e: unknown) => e instanceof Anthropic.APIError && [400, 401, 403, 404].includes(e.status ?? 0);

/** Runs jobs a few at a time, in order. Returns the error that stopped it, if one did. */
export async function runJobs<T>(jobs: T[], atOnce: number, one: (job: T) => Promise<void>): Promise<unknown> {
  const queue = [...jobs];
  let stopped: unknown;
  await Promise.all(Array.from({ length: atOnce }, async () => {
    try {
      for (let j = queue.shift(); j !== undefined && !stopped; j = queue.shift()) await one(j);
    } catch (e) {
      stopped = e;
    }
  }));
  return stopped;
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

export function saveRun(kind: string, data: unknown): string {
  const dir = path.join(root, "runs", kind, new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "results.json"), JSON.stringify(data, null, 2) + "\n");
  return path.relative(root, dir);
}
