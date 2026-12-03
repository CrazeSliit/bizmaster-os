/**
 * Every cache key, tag and TTL in one place (E-51). Keys are `bos:<entity>[:<scope>:<id>]`.
 *
 * What is cached, and why these lifetimes:
 *
 *  • settings / working calendar — global configuration, read on almost every request and by
 *    every job, changed a few times a year. Invalidated the moment it changes (in this process
 *    and, through the bus, in the others), so the TTL is only a backstop: 5 min fresh, then up
 *    to 25 min stale-while-revalidate, and the last good value if the database is briefly down.
 *  • company-wide KPI values — 2–6 aggregate queries each, shown on dashboards that several
 *    people open. Invalidated by every committed change (the "data" tag, raised by the audit
 *    logger), so the TTL only covers values that move with the clock (overdue counts): 30 s
 *    fresh + 90 s stale-while-revalidate.
 *  • unread notification count — private, so the key and tag carry the user id, no
 *    stale-while-revalidate and never served stale on error: 60 s, invalidated on every new or
 *    read notification for that user.
 *
 * Never cached: sessions, permissions and the actor (SEC-S3, E-21), secrets, HR / payroll
 * figures, record lists and detail pages (they must show the user's own change at once).
 */
import type { CachePolicy } from "@/server/cache/memory";

const PREFIX = "bos";

export const TAG = {
  /** Any business data committed (raised for every successful audited mutation). */
  data: `${PREFIX}:data`,
  settings: `${PREFIX}:settings`,
  calendar: `${PREFIX}:calendar`,
  notifications: (userId: string) => `${PREFIX}:user:${userId}:notifications`,
} as const;

export const KEY = {
  setting: (key: string) => `${PREFIX}:setting:${key}`,
  calendar: () => `${PREFIX}:calendar`,
  kpi: (key: string, periodKey: string) => `${PREFIX}:kpi:${key}:${periodKey}`,
  unread: (userId: string) => `${PREFIX}:user:${userId}:unread`,
} as const;

const MIN = 60_000;

export const POLICY = {
  setting: { freshMs: 5 * MIN, staleMs: 25 * MIN, tags: [TAG.settings], serveStaleOnError: true },
  calendar: { freshMs: 5 * MIN, staleMs: 25 * MIN, tags: [TAG.calendar, TAG.settings], serveStaleOnError: true },
  kpi: { freshMs: 30_000, staleMs: 90_000, tags: [TAG.data], serveStaleOnError: true },
  unread: (userId: string): CachePolicy => ({
    freshMs: MIN,
    staleMs: 0,
    tags: [TAG.notifications(userId)],
    serveStaleOnError: false,
  }),
} satisfies Record<string, CachePolicy | ((id: string) => CachePolicy)>;
