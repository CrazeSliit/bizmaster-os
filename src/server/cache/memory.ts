/**
 * Cache-first reads, in process (DECISIONS.md E-51).
 *
 *   fresh  → returned straight from memory
 *   stale  → returned at once, refreshed in the background (stale-while-revalidate)
 *   miss   → one load per key, however many callers arrive together (single-flight)
 *   error  → the last good value, if the policy allows it and nothing has invalidated it
 *
 * Invalidation is by tag and O(1): every tag has a generation counter, an entry
 * remembers the generations it was loaded under, and a bumped tag makes the
 * entry unusable. A load that started before an invalidation never writes its
 * (now outdated) result into the cache. Other processes learn about
 * invalidations through src/server/cache/bus.ts.
 *
 * Only global configuration, company-wide aggregates and per-user values under
 * a user-scoped key are cached — see src/server/cache/keys.ts. Authentication,
 * permissions (SEC-S3) and record detail pages are never cached here.
 */
import { logger } from "@/server/logger";

export interface CachePolicy {
  /** Served without a database round trip for this long. */
  freshMs: number;
  /** After `freshMs`, served while one background refresh runs, for this much longer (0 = no SWR). */
  staleMs: number;
  /** Invalidation tags. Private values must carry the owner's scope in their key *and* tags. */
  tags: readonly string[];
  /** If loading fails, return the last good value (never for anything invalidated since). */
  serveStaleOnError?: boolean;
}

interface Entry {
  value: unknown;
  freshUntil: number;
  staleUntil: number;
  gens: string;
  tags: readonly string[];
}

interface Stats {
  hits: number;
  staleHits: number;
  misses: number;
  loads: number;
  loadErrors: number;
  staleOnError: number;
  invalidations: number;
}

interface State {
  entries: Map<string, Entry>;
  inflight: Map<string, Promise<unknown>>;
  tagGen: Map<string, number>;
  /** Bumped by invalidateAll: outdates every entry and every load in flight. */
  epoch: number;
  stats: Stats;
}

const MAX_ENTRIES = 5_000;

const emptyStats = (): Stats => ({
  hits: 0,
  staleHits: 0,
  misses: 0,
  loads: 0,
  loadErrors: 0,
  staleOnError: 0,
  invalidations: 0,
});

// One cache per process, also across Next.js dev hot reloads.
const g = globalThis as unknown as { __bosCache?: State };
const state: State = (g.__bosCache ??= {
  entries: new Map(),
  inflight: new Map(),
  tagGen: new Map(),
  epoch: 0,
  stats: emptyStats(),
});

function gensOf(tags: readonly string[]): string {
  return `e${state.epoch}|` + tags.map((t) => `${t}#${state.tagGen.get(t) ?? 0}`).join("|");
}

function store(key: string, value: unknown, policy: CachePolicy, gens: string) {
  // Only keep it if nothing was invalidated while it loaded.
  if (gensOf(policy.tags) !== gens) return;
  const now = Date.now();
  state.entries.delete(key);
  state.entries.set(key, {
    value,
    freshUntil: now + policy.freshMs,
    staleUntil: now + policy.freshMs + policy.staleMs,
    gens,
    tags: policy.tags,
  });
  while (state.entries.size > MAX_ENTRIES) {
    const oldest = state.entries.keys().next().value as string;
    state.entries.delete(oldest);
  }
}

function load<T>(key: string, policy: CachePolicy, loader: () => Promise<T>): Promise<T> {
  const gens = gensOf(policy.tags);
  const flightKey = `${key}@${gens}`;
  const running = state.inflight.get(flightKey);
  if (running) return running as Promise<T>;
  state.stats.loads++;
  const p = (async () => {
    try {
      const value = await loader();
      store(key, value, policy, gens);
      return value;
    } finally {
      state.inflight.delete(flightKey);
    }
  })();
  state.inflight.set(flightKey, p);
  return p;
}

/** Cache-first read of `key`; `loader` runs only on a miss (or in the background when stale). */
export async function cached<T>(key: string, policy: CachePolicy, loader: () => Promise<T>): Promise<T> {
  const now = Date.now();
  const entry = state.entries.get(key);
  const usable = entry && entry.gens === gensOf(policy.tags) ? entry : undefined;
  if (usable && now < usable.freshUntil) {
    state.stats.hits++;
    return usable.value as T;
  }
  if (usable && now < usable.staleUntil) {
    state.stats.staleHits++;
    load(key, policy, loader).catch((err) => {
      state.stats.loadErrors++;
      logger.warn({ err, key }, "cache background refresh failed");
    });
    return usable.value as T;
  }
  state.stats.misses++;
  try {
    return await load(key, policy, loader);
  } catch (err) {
    state.stats.loadErrors++;
    // The database is unavailable: the last good value is better than an error page — unless it was invalidated.
    if (policy.serveStaleOnError && usable) {
      state.stats.staleOnError++;
      logger.warn({ err, key }, "serving stale cache entry: load failed");
      return usable.value as T;
    }
    throw err;
  }
}

/** Invalidate every entry carrying any of `tags`, in this process. */
export function invalidateLocal(tags: readonly string[]): void {
  if (!tags.length) return;
  state.stats.invalidations++;
  for (const t of tags) state.tagGen.set(t, (state.tagGen.get(t) ?? 0) + 1);
}

/** Drop everything (tests, and after the invalidation bus reconnects — messages may have been missed). */
export function invalidateAll(): void {
  state.entries.clear();
  state.epoch++;
  state.stats.invalidations++;
}

/** Test helper: an empty cache and zeroed counters. */
export function resetCache(): void {
  invalidateAll();
  state.inflight.clear();
  state.stats = emptyStats();
}

export function cacheStats(): Stats & { entries: number } {
  return { ...state.stats, entries: state.entries.size };
}
