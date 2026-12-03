/** E-51 / 5.7 the bell's stream: pushed on change, no polling while the bus is up, slow poll when it is down. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BusEvent } from "@/server/cache/bus";
import { ChangeBus, isPooledUrl, parseMessage, pgConnectionString } from "@/server/cache/bus";
import { unreadStream, type StreamOptions } from "@/server/services/notification-stream";

const OPTS: StreamOptions = {
  lifetimeMs: 300_000,
  heartbeatMs: 25_000,
  fallbackPollMs: 60_000,
  debounceMs: 250,
  retryMs: 15_000,
};

function fakeBus(up = true) {
  const handlers = new Set<(e: BusEvent) => void>();
  return {
    up,
    subscribe(h: (e: BusEvent) => void) {
      handlers.add(h);
      return () => handlers.delete(h);
    },
    isUp() {
      return this.up;
    },
    emit(e: BusEvent) {
      for (const h of handlers) h(e);
    },
    get listeners() {
      return handlers.size;
    },
  };
}

/** Read everything the stream writes into `out`. */
function collect(stream: ReadableStream<Uint8Array>) {
  const out: string[] = [];
  const state = { done: false };
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  void (async () => {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        state.done = true;
        return;
      }
      out.push(decoder.decode(value));
    }
  })();
  return {
    out,
    state,
    counts: () => out.filter((x) => x.startsWith("event: unread")).map((x) => Number(/data: (\d+)/.exec(x)![1])),
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("unread notification stream", () => {
  it("sends the count on open, then only when this user's notifications change", async () => {
    let n = 2;
    const count = vi.fn(async () => n);
    const bus = fakeBus();
    const s = collect(unreadStream("u1", count, bus, OPTS));
    await vi.advanceTimersByTimeAsync(0);
    expect(s.out[0]).toBe("retry: 15000\n\n");
    expect(s.counts()).toEqual([2]);

    bus.emit({ t: "user", u: "someone-else" });
    bus.emit({ t: "inv", tags: ["bos:data"] });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(count).toHaveBeenCalledTimes(1);

    n = 3;
    bus.emit({ t: "user", u: "u1" });
    await vi.advanceTimersByTimeAsync(300);
    expect(s.counts()).toEqual([2, 3]);
  });

  it("a burst of changes costs one count; an unchanged count is not re-sent", async () => {
    const count = vi.fn(async () => 1);
    const bus = fakeBus();
    const s = collect(unreadStream("u1", count, bus, OPTS));
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 10; i++) bus.emit({ t: "user", u: "u1" });
    await vi.advanceTimersByTimeAsync(300);
    expect(count).toHaveBeenCalledTimes(2);
    expect(s.counts()).toEqual([1]);
  });

  it("while the bus is up there is no polling — only a heartbeat that never touches the database", async () => {
    const count = vi.fn(async () => 0);
    const s = collect(unreadStream("u1", count, fakeBus(true), OPTS));
    await vi.advanceTimersByTimeAsync(180_000);
    expect(count).toHaveBeenCalledTimes(1);
    expect(s.out.filter((x) => x === ": ping\n\n").length).toBe(7);
  });

  it("with the bus down it falls back to one count a minute", async () => {
    const count = vi.fn(async () => 0);
    collect(unreadStream("u1", count, fakeBus(false), OPTS));
    await vi.advanceTimersByTimeAsync(180_000);
    expect(count).toHaveBeenCalledTimes(1 + 3);
  });

  it("a resync after the bus reconnects recounts", async () => {
    let n = 0;
    const bus = fakeBus();
    const s = collect(unreadStream("u1", async () => n, bus, OPTS));
    await vi.advanceTimersByTimeAsync(0);
    n = 4;
    bus.emit({ t: "resync" });
    await vi.advanceTimersByTimeAsync(300);
    expect(s.counts()).toEqual([0, 4]);
  });

  it("closes after its lifetime (the browser reconnects and re-authenticates) and unsubscribes", async () => {
    const bus = fakeBus();
    const s = collect(unreadStream("u1", async () => 0, bus, OPTS));
    await vi.advanceTimersByTimeAsync(0);
    expect(bus.listeners).toBe(1);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(s.state.done).toBe(true);
    expect(bus.listeners).toBe(0);
  });

  it("closes when the count fails (e.g. the session was revoked or the database is down)", async () => {
    const bus = fakeBus();
    const s = collect(
      unreadStream(
        "u1",
        async () => {
          throw new Error("down");
        },
        bus,
        OPTS,
      ),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(s.state.done).toBe(true);
    expect(bus.listeners).toBe(0);
  });

  it("closes when the client goes away", async () => {
    const bus = fakeBus();
    const ac = new AbortController();
    const s = collect(unreadStream("u1", async () => 0, bus, OPTS, ac.signal));
    await vi.advanceTimersByTimeAsync(0);
    ac.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.state.done).toBe(true);
    expect(bus.listeners).toBe(0);
  });
});

describe("change bus helpers", () => {
  it("accepts only well-formed messages", () => {
    expect(parseMessage('{"t":"outbox"}')).toEqual({ t: "outbox" });
    expect(parseMessage('{"t":"user","u":"cmx0abc"}')).toEqual({ t: "user", u: "cmx0abc" });
    expect(parseMessage('{"t":"inv","tags":["bos:data"]}')).toEqual({ t: "inv", tags: ["bos:data"] });
    expect(parseMessage("not json")).toBeNull();
    expect(parseMessage('{"t":"user","u":"x; DROP TABLE"}')).toBeNull();
    expect(parseMessage('{"t":"inv","tags":[1]}')).toBeNull();
    expect(parseMessage(JSON.stringify({ t: "inv", tags: Array(21).fill("x") }))).toBeNull();
    expect(parseMessage('{"t":"resync"}')).toBeNull(); // only the bus itself raises resync
  });

  it("recognises pooled connection strings, which cannot LISTEN", () => {
    expect(isPooledUrl("postgresql://u:p@ep-x-pooler.c-2.us-east-1.aws.neon.tech/db?sslmode=require")).toBe(true);
    expect(isPooledUrl("postgresql://u:p@host:6432/db?pgbouncer=true")).toBe(true);
    expect(isPooledUrl("postgresql://u:p@ep-x.c-2.us-east-1.aws.neon.tech/db")).toBe(false);
    expect(isPooledUrl("postgresql://bizmaster:bizmaster@localhost:5432/bizmaster?schema=public")).toBe(false);
  });

  it("strips Prisma-only parameters for pg", () => {
    expect(pgConnectionString("postgresql://u:p@h:5432/db?schema=public&sslmode=require&connection_limit=5")).toBe(
      "postgresql://u:p@h:5432/db?sslmode=require",
    );
  });

  it("without a usable URL the bus reports unsupported and never delivers", () => {
    const pooled = new ChangeBus("postgresql://u:p@ep-x-pooler.neon.tech/db");
    const handler = vi.fn();
    pooled.subscribe(handler);
    expect(pooled.state).toBe("unsupported");
    expect(pooled.isUp()).toBe(false);
    const none = new ChangeBus(null);
    none.start();
    expect(none.state).toBe("unsupported");
  });
});
