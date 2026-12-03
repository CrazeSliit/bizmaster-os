/**
 * Change bus over Postgres LISTEN/NOTIFY (E-51) — the database we already run, no extra service.
 *
 * Senders `publish(tx, message)` inside the mutation's own transaction: Postgres delivers a
 * NOTIFY only when that transaction commits (and folds duplicates within it), so listeners never
 * hear about changes that rolled back. Each process (Next.js app, worker) holds one listening
 * connection and reacts by invalidating its cache, waking the outbox dispatcher or pushing to the
 * notification stream.
 *
 * LISTEN needs a session-pinned connection. Through a transaction-pooling PgBouncer (e.g. a Neon
 * "-pooler" host) it cannot work, so the bus reports "unsupported" and every consumer falls back to
 * its TTL / slow-poll path; set DATABASE_DIRECT_URL to the direct connection string to enable it.
 * If the connection drops, the bus reconnects with back-off and, once back, tells its subscribers
 * to resync (messages may have been missed while it was down).
 */
import { Client } from "pg";
import type { Db } from "@/server/db";
import { logger } from "@/server/logger";

export const CHANNEL = "bos_changes";

export type BusMessage =
  /** Invalidate these cache tags. */
  | { t: "inv"; tags: string[] }
  /** This user's notifications changed (new or read). */
  | { t: "user"; u: string }
  /** New domain events are waiting in the outbox. */
  | { t: "outbox" };

/** What subscribers receive: wire messages, plus "resync" after a reconnect. */
export type BusEvent = BusMessage | { t: "resync" };

export type BusState = "off" | "connecting" | "up" | "down" | "unsupported" | "closed";

const MAX_TAGS = 20;
const MAX_PAYLOAD = 7_900; // Postgres NOTIFY limit is 8000 bytes

/** Validate a NOTIFY payload; anything unexpected is ignored rather than trusted. */
export function parseMessage(raw: string): BusMessage | null {
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!v || typeof v !== "object") return null;
  const m = v as Record<string, unknown>;
  if (m.t === "outbox") return { t: "outbox" };
  if (m.t === "user" && typeof m.u === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(m.u)) return { t: "user", u: m.u };
  if (
    m.t === "inv" &&
    Array.isArray(m.tags) &&
    m.tags.length <= MAX_TAGS &&
    m.tags.every((x) => typeof x === "string" && x.length <= 200)
  ) {
    return { t: "inv", tags: m.tags as string[] };
  }
  return null;
}

/** Send inside the caller's transaction (or on its own when `db` is the base client). */
export async function publish(db: Db, msg: BusMessage): Promise<void> {
  const payload = JSON.stringify(msg);
  if (payload.length > MAX_PAYLOAD) throw new Error("bus message too large");
  // $executeRaw: pg_notify returns void, which a $queryRaw result can't deserialize.
  await db.$executeRaw`SELECT pg_notify(${CHANNEL}, ${payload})`;
}

/** `pg` does not understand Prisma's `?schema=` parameter. */
export function pgConnectionString(url: string): string {
  const u = new URL(url);
  u.searchParams.delete("schema");
  u.searchParams.delete("pgbouncer");
  u.searchParams.delete("connection_limit");
  return u.toString();
}

/** Transaction-pooled endpoints can't hold a LISTEN. */
export function isPooledUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.hostname.includes("-pooler") || u.searchParams.get("pgbouncer") === "true";
  } catch {
    return true;
  }
}

let reachable: boolean | null = null;

/**
 * Can any process be listening? Only with a session-pinned URL (DATABASE_DIRECT_URL, or a
 * DATABASE_URL that is not pooled). If not, publishing would only add a round trip to every
 * write transaction for nobody to hear, so it is skipped.
 */
export function busReachable(): boolean {
  if (reachable === null) {
    const direct = process.env.DATABASE_DIRECT_URL;
    const url = process.env.DATABASE_URL;
    reachable = !!direct || (!!url && !isPooledUrl(url));
  }
  return reachable;
}

type Handler = (e: BusEvent) => void;

export class ChangeBus {
  state: BusState = "off";
  private client: Client | null = null;
  private handlers = new Set<Handler>();
  private retryMs = 1_000;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private connectedBefore = false;
  private warned = false;

  constructor(private readonly url: string | null) {}

  /** Listen for changes; starts the connection on first use. Returns the unsubscribe function. */
  subscribe(handler: Handler): () => void {
    this.handlers.add(handler);
    this.start();
    return () => {
      this.handlers.delete(handler);
    };
  }

  isUp(): boolean {
    return this.state === "up";
  }

  start(): void {
    if (this.state !== "off") return;
    void this.connect();
  }

  async close(): Promise<void> {
    this.state = "closed";
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const c = this.client;
    this.client = null;
    this.handlers.clear();
    if (c) await c.end().catch(() => undefined);
  }

  private async connect(): Promise<void> {
    if (this.state === "closed") return;
    if (!this.url || isPooledUrl(this.url)) {
      this.state = "unsupported";
      if (!this.warned) {
        this.warned = true;
        logger.warn(
          "change bus off: no session-pinned database URL (set DATABASE_DIRECT_URL) — caches rely on TTLs, streams poll slowly",
        );
      }
      return;
    }
    this.state = "connecting";
    const client = new Client({
      connectionString: pgConnectionString(this.url),
      connectionTimeoutMillis: 5_000,
      keepAlive: true,
    });
    client.on("notification", (n) => {
      if (n.channel !== CHANNEL || !n.payload) return;
      const msg = parseMessage(n.payload);
      if (msg) this.deliver(msg);
    });
    client.on("error", (err) => this.lost(client, err));
    client.on("end", () => this.lost(client));
    try {
      await client.connect();
      await client.query(`LISTEN ${CHANNEL}`);
    } catch (err) {
      await client.end().catch(() => undefined);
      this.lost(client, err);
      return;
    }
    // close() may have run while we were connecting.
    if ((this.state as BusState) === "closed") {
      await client.end().catch(() => undefined);
      return;
    }
    this.client = client;
    this.state = "up";
    this.retryMs = 1_000;
    if (this.connectedBefore) {
      logger.info("change bus reconnected — resyncing");
      this.deliver({ t: "resync" });
    }
    this.connectedBefore = true;
  }

  private lost(client: Client, err?: unknown): void {
    if (this.state === "closed" || (this.client && this.client !== client)) return;
    if (this.state === "down" && !this.client) return;
    this.client = null;
    this.state = "down";
    logger.warn({ err }, "change bus connection lost — retrying");
    const wait = this.retryMs;
    this.retryMs = Math.min(this.retryMs * 2, 30_000);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.connect();
    }, wait);
    this.retryTimer.unref?.();
  }

  private deliver(e: BusEvent): void {
    for (const h of this.handlers) {
      try {
        h(e);
      } catch (err) {
        logger.error({ err, event: e.t }, "change bus handler failed");
      }
    }
  }
}

const g = globalThis as unknown as { __bosBus?: ChangeBus };

/** The process-wide bus. CHANGE_BUS=off disables it (the integration tests do). */
export function changeBus(): ChangeBus {
  if (!g.__bosBus) {
    const off = process.env.CHANGE_BUS === "off";
    g.__bosBus = new ChangeBus(off ? null : process.env.DATABASE_DIRECT_URL || process.env.DATABASE_URL || null);
    if (off) g.__bosBus.state = "unsupported";
  }
  return g.__bosBus;
}
