/**
 * The bell's server-sent event stream (5.7), event-driven (E-51).
 *
 * Before: every open tab counted its unread notifications every 15 s, all day.
 * Now: the stream sends the count when it opens and again only when this user's notifications
 * change (a bus message from whichever process created or read them). The count itself is
 * cached per user, so several tabs of one person share one query. A comment line every 25 s keeps
 * proxies from closing the idle connection without touching the database. If the bus is not
 * available the stream falls back to a slow 60 s poll. The stream closes after five minutes; the
 * browser reconnects and the session is validated again (revocation, idle timeout).
 */
import type { BusEvent } from "@/server/cache/bus";

export interface StreamBus {
  subscribe(handler: (e: BusEvent) => void): () => void;
  isUp(): boolean;
}

export interface StreamOptions {
  lifetimeMs: number;
  heartbeatMs: number;
  fallbackPollMs: number;
  /** Coalesce bursts (e.g. ten reminders in one job run) into one count. */
  debounceMs: number;
  /** Reconnect delay the browser should use. */
  retryMs: number;
}

export const STREAM_DEFAULTS: StreamOptions = {
  lifetimeMs: 5 * 60_000,
  heartbeatMs: 25_000,
  fallbackPollMs: 60_000,
  debounceMs: 250,
  retryMs: 15_000,
};

export function unreadStream(
  userId: string,
  count: () => Promise<number>,
  bus: StreamBus,
  opts: StreamOptions = STREAM_DEFAULTS,
  signal?: AbortSignal,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const timers: ReturnType<typeof setTimeout>[] = [];
  let unsubscribe: (() => void) | null = null;
  let closed = false;
  let last: number | null = null;
  let debounce: ReturnType<typeof setTimeout> | null = null;

  return new ReadableStream<Uint8Array>({
    start(controller) {
      const close = () => {
        if (closed) return;
        closed = true;
        unsubscribe?.();
        for (const t of timers) clearInterval(t);
        if (debounce) clearTimeout(debounce);
        try {
          controller.close();
        } catch {
          // already closed by the client
        }
      };
      const write = (text: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          close();
        }
      };
      const push = async () => {
        if (closed) return;
        try {
          const n = await count();
          if (n !== last) {
            last = n;
            write(`event: unread\ndata: ${n}\n\n`);
          }
        } catch {
          close();
        }
      };
      const soon = () => {
        if (debounce) clearTimeout(debounce);
        debounce = setTimeout(() => {
          debounce = null;
          void push();
        }, opts.debounceMs);
      };

      write(`retry: ${opts.retryMs}\n\n`);
      unsubscribe = bus.subscribe((e) => {
        if ((e.t === "user" && e.u === userId) || e.t === "resync") soon();
      });
      void push();
      timers.push(setInterval(() => write(": ping\n\n"), opts.heartbeatMs));
      timers.push(
        setInterval(() => {
          if (!bus.isUp()) void push();
        }, opts.fallbackPollMs),
      );
      timers.push(setTimeout(close, opts.lifetimeMs));
      signal?.addEventListener("abort", close);
    },
    cancel() {
      closed = true;
      unsubscribe?.();
      for (const t of timers) clearInterval(t);
      if (debounce) clearTimeout(debounce);
    },
  });
}
