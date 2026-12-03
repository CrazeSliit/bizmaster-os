/** E-51 cache-first reads: fresh / stale / miss, invalidation, single-flight, failure fallbacks, scoping. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cacheStats,
  cached,
  invalidateAll,
  invalidateLocal,
  resetCache,
  type CachePolicy,
} from "@/server/cache/memory";
import { KEY, POLICY, TAG } from "@/server/cache/keys";

const P: CachePolicy = { freshMs: 1_000, staleMs: 4_000, tags: ["t:a"], serveStaleOnError: true };

/** A loader that counts calls and returns the next value (or throws when told to). */
function source(values: unknown[] = []) {
  let i = 0;
  let failNext = false;
  const fn = vi.fn(async () => {
    if (failNext) throw new Error("database unavailable");
    return values[Math.min(i++, values.length - 1)];
  });
  return Object.assign(fn, { fail: (v = true) => (failNext = v) });
}

/** A loader the test resolves by hand. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

beforeEach(() => {
  vi.useFakeTimers();
  resetCache();
});
afterEach(() => vi.useRealTimers());

describe("cache miss and hit", () => {
  it("loads on a miss, then serves from memory while fresh", async () => {
    const load = source([1]);
    expect(await cached("k", P, load)).toBe(1);
    expect(await cached("k", P, load)).toBe(1);
    expect(load).toHaveBeenCalledTimes(1);
    expect(cacheStats()).toMatchObject({ misses: 1, hits: 1, loads: 1, entries: 1 });
  });

  it("caches null results too (a KPI with no data yet)", async () => {
    const load = source([null]);
    await cached("k", P, load);
    expect(await cached("k", P, load)).toBeNull();
    expect(load).toHaveBeenCalledTimes(1);
  });
});

describe("stale-while-revalidate", () => {
  it("a stale entry is returned at once and refreshed in the background", async () => {
    const load = source([1, 2]);
    await cached("k", P, load);
    vi.advanceTimersByTime(1_500); // past fresh, inside stale
    expect(await cached("k", P, load)).toBe(1);
    expect(cacheStats().staleHits).toBe(1);
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    expect(await cached("k", P, load)).toBe(2);
  });

  it("past the stale window it is a miss again and the caller waits for the database", async () => {
    const load = source([1, 2]);
    await cached("k", P, load);
    vi.advanceTimersByTime(5_100);
    expect(await cached("k", P, load)).toBe(2);
    expect(cacheStats().misses).toBe(2);
  });

  it("private values have no stale window", async () => {
    const policy = POLICY.unread("u1");
    expect(policy.staleMs).toBe(0);
    expect(policy.serveStaleOnError).toBe(false);
    const load = source([3, 4]);
    await cached(KEY.unread("u1"), policy, load);
    vi.advanceTimersByTime(policy.freshMs + 1);
    expect(await cached(KEY.unread("u1"), policy, load)).toBe(4);
  });
});

describe("invalidation", () => {
  it("a tag invalidation forces a reload; other tags are untouched", async () => {
    const a = source([1, 2]);
    const b = source(["x"]);
    await cached("a", P, a);
    await cached("b", { ...P, tags: ["t:b"] }, b);
    invalidateLocal(["t:a"]);
    expect(await cached("a", P, a)).toBe(2);
    expect(await cached("b", { ...P, tags: ["t:b"] }, b)).toBe("x");
    expect(b).toHaveBeenCalledTimes(1);
  });

  it("a load that started before an invalidation does not write its outdated result", async () => {
    const d = deferred<number>();
    const first = cached("k", P, () => d.promise);
    invalidateLocal(["t:a"]); // the data changed while we were reading it
    d.resolve(1);
    expect(await first).toBe(1); // the caller that asked before the change gets what it asked for…
    const load = source([2]);
    expect(await cached("k", P, load)).toBe(2); // …but nobody after the change sees it
  });

  it("invalidateAll (after the bus reconnects) outdates loads in flight under any tag", async () => {
    const d = deferred<number>();
    const first = cached("k", { ...P, tags: ["never-bumped"] }, () => d.promise);
    invalidateAll();
    d.resolve(1);
    await first;
    expect(await cached("k", { ...P, tags: ["never-bumped"] }, source([2]))).toBe(2);
  });

  it("a stale entry that was invalidated is never served", async () => {
    const load = source([1, 2]);
    await cached("k", P, load);
    vi.advanceTimersByTime(1_500);
    invalidateLocal(["t:a"]);
    expect(await cached("k", P, load)).toBe(2);
  });
});

describe("stampede protection (single-flight)", () => {
  it("100 simultaneous requests for a missing key make one database call", async () => {
    const d = deferred<string>();
    const load = vi.fn(() => d.promise);
    const all = Array.from({ length: 100 }, () => cached("hot", P, load));
    d.resolve("v");
    expect(new Set(await Promise.all(all))).toEqual(new Set(["v"]));
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("many stale readers trigger one background refresh", async () => {
    const load = source([1, 2]);
    await cached("k", P, load);
    vi.advanceTimersByTime(1_500);
    await Promise.all(Array.from({ length: 50 }, () => cached("k", P, load)));
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  });

  it("after an invalidation, waiting callers join a new load instead of the outdated one", async () => {
    const old = deferred<number>();
    const first = cached("k", P, () => old.promise);
    invalidateLocal(["t:a"]);
    const fresh = vi.fn(async () => 2);
    const second = cached("k", P, fresh);
    old.resolve(1);
    expect(await first).toBe(1);
    expect(await second).toBe(2);
    expect(fresh).toHaveBeenCalledTimes(1);
  });
});

describe("failure fallbacks", () => {
  it("database down: the last good value is served (global data), and the error is not cached", async () => {
    const load = source([1, 2]);
    await cached("k", P, load);
    vi.advanceTimersByTime(5_100); // expired
    load.fail();
    expect(await cached("k", P, load)).toBe(1);
    expect(cacheStats().staleOnError).toBe(1);
    load.fail(false);
    expect(await cached("k", P, load)).toBe(2);
  });

  it("without a previous value the error reaches the caller", async () => {
    const load = source([1]);
    load.fail();
    await expect(cached("k", P, load)).rejects.toThrow("database unavailable");
    load.fail(false);
    expect(await cached("k", P, load)).toBe(1);
  });

  it("private data is never served stale on error", async () => {
    const policy = POLICY.unread("u1");
    const load = source([5]);
    await cached(KEY.unread("u1"), policy, load);
    vi.advanceTimersByTime(policy.freshMs + 1);
    load.fail();
    await expect(cached(KEY.unread("u1"), policy, load)).rejects.toThrow();
  });

  it("an invalidated value is not served even when the database is down", async () => {
    const load = source([1]);
    await cached("k", P, load);
    invalidateLocal(["t:a"]);
    load.fail();
    await expect(cached("k", P, load)).rejects.toThrow();
  });

  it("a failed background refresh keeps the stale value until the window ends", async () => {
    const load = source([1]);
    await cached("k", P, load);
    vi.advanceTimersByTime(1_500);
    load.fail();
    expect(await cached("k", P, load)).toBe(1);
    await vi.waitFor(() => expect(cacheStats().loadErrors).toBe(1));
    expect(await cached("k", P, load)).toBe(1);
  });
});

describe("scoping and size", () => {
  it("per-user keys never answer for another user; invalidating one user leaves the other cached", async () => {
    const a = source([1, 9]);
    const b = source([2]);
    expect(await cached(KEY.unread("alice"), POLICY.unread("alice"), a)).toBe(1);
    expect(await cached(KEY.unread("bob"), POLICY.unread("bob"), b)).toBe(2);
    invalidateLocal([TAG.notifications("alice")]);
    expect(await cached(KEY.unread("alice"), POLICY.unread("alice"), a)).toBe(9);
    expect(await cached(KEY.unread("bob"), POLICY.unread("bob"), b)).toBe(2);
    expect(b).toHaveBeenCalledTimes(1);
    expect(KEY.unread("alice")).not.toBe(KEY.unread("bob"));
  });

  it("keeps at most 5000 entries, dropping the oldest", async () => {
    for (let i = 0; i <= 5_000; i++) await cached(`k${i}`, P, async () => i);
    expect(cacheStats().entries).toBe(5_000);
    const reload = vi.fn(async () => -1);
    expect(await cached("k0", P, reload)).toBe(-1);
    expect(await cached("k5000", P, reload)).toBe(5_000);
  });

  it("every KPI and setting key carries the project prefix and its invalidation tag", () => {
    expect(KEY.kpi("finance.revenue", "2026-11")).toBe("bos:kpi:finance.revenue:2026-11");
    expect(POLICY.kpi.tags).toContain(TAG.data);
    expect(POLICY.calendar.tags).toEqual(expect.arrayContaining([TAG.calendar, TAG.settings]));
  });
});
