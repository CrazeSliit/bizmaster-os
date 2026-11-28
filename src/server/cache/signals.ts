/**
 * What services call when something changed (E-51). Each helper invalidates this process's cache
 * at once — so the request that made the change reads its own write — and publishes the same
 * change on the bus inside the caller's transaction, so every other process hears about it when
 * (and only if) the transaction commits.
 */
import type { Db } from "@/server/db";
import { busReachable, changeBus, publish, type BusEvent, type BusMessage } from "@/server/cache/bus";
import { TAG } from "@/server/cache/keys";
import { invalidateAll, invalidateLocal } from "@/server/cache/memory";

// One NOTIFY of each kind per transaction is enough (Postgres folds duplicates anyway; this saves the round trips).
const sentInTx = new WeakMap<object, Set<string>>();

/** Prisma's interactive-transaction client has no `$transaction` (it is on Prisma's deny list). */
function isTransaction(db: Db): boolean {
  return typeof (db as { $transaction?: unknown }).$transaction !== "function";
}

async function send(db: Db, msg: BusMessage): Promise<void> {
  // Nobody can LISTEN (pooled URL, no DATABASE_DIRECT_URL): don't spend a round trip per write on it.
  if (!busReachable()) return;
  if (isTransaction(db)) {
    const key = JSON.stringify(msg);
    let sent = sentInTx.get(db);
    if (!sent) sentInTx.set(db, (sent = new Set()));
    if (sent.has(key)) return;
    sent.add(key);
  }
  await publish(db, msg);
}

/** Business data was committed: company-wide aggregates (KPIs) are outdated. */
export async function signalDataChanged(db: Db): Promise<void> {
  invalidateLocal([TAG.data]);
  await send(db, { t: "inv", tags: [TAG.data] });
}

/** Configuration changed (settings, holidays). */
export async function signalConfigChanged(db: Db, tags: string[]): Promise<void> {
  invalidateLocal(tags);
  await send(db, { t: "inv", tags });
}

/** A user's notifications changed: their unread count and open notification streams. */
export async function signalUserNotifications(db: Db, userId: string): Promise<void> {
  invalidateLocal([TAG.notifications(userId)]);
  await send(db, { t: "user", u: userId });
}

/** New domain events: wake the outbox dispatcher. */
export async function signalOutbox(db: Db): Promise<void> {
  await send(db, { t: "outbox" });
}

/** How a bus event changes this process's cache. */
export function applyBusEvent(e: BusEvent): void {
  if (e.t === "inv") invalidateLocal(e.tags);
  else if (e.t === "user") invalidateLocal([TAG.notifications(e.u)]);
  else if (e.t === "resync") invalidateAll();
}

const syncing = new WeakSet<object>();

/** Apply invalidations published by other processes to this process's cache (idempotent). */
export function ensureCacheSync(): void {
  const bus = changeBus();
  if (syncing.has(bus)) return;
  syncing.add(bus);
  bus.subscribe(applyBusEvent);
}
