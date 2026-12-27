const running = new Map<string, Promise<unknown>>();
const recent = new Map<string, { at: number; value: unknown }>();
const MAX_RECENT = 50;
const RECENT_MS = 10 * 60_000;

/** Parallel calls with the same key share one run. Keys must include the user id. */
export function singleFlight<T>(key: string, run: () => Promise<T>): Promise<T> {
  const current = running.get(key);
  if (current) return current as Promise<T>;
  const next = Promise.resolve().then(run).finally(() => running.delete(key));
  running.set(key, next);
  return next;
}

export async function hashInput(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Short-lived reuse of a successful result for identical input within this server instance. */
export async function reuseOrRun<T>(key: string, run: () => Promise<T>, opts: { force?: boolean; keep: (value: T) => boolean }): Promise<T> {
  const hit = recent.get(key);
  if (!opts.force && hit && Date.now() - hit.at < RECENT_MS) return hit.value as T;
  return singleFlight(key, async () => {
    const value = await run();
    if (opts.keep(value)) {
      recent.delete(key);
      recent.set(key, { at: Date.now(), value });
      if (recent.size > MAX_RECENT) recent.delete(recent.keys().next().value as string);
    }
    return value;
  });
}

export function resetDedupe() {
  running.clear();
  recent.clear();
}
