/**
 * Notifications core (5.7): in-app notification centre + email deliveries,
 * per-type preferences, quiet hours (except urgent) and the 07:30 daily
 * digest. WhatsApp and web push are optional channels added later behind
 * the same delivery table (DECISIONS.md E-19).
 */
import type { NotificationPriority } from "@prisma/client";
import { prisma, type Db } from "@/server/db";
import { NotFoundError, ValidationError } from "@/server/errors";
import { requireHuman } from "@/server/policies/access";
import type { Actor } from "@/server/policies/actor";
import { configuredMailer, type Mailer } from "@/server/integrations/email/mailer";
import { NOTIFICATION_TYPES, isNotificationType, type NotificationType } from "@/server/services/notification-types";
import { TIME_ZONE } from "@/config/brand";
import { quietHoursEnd } from "@/lib/quiet-hours";
import { localTime } from "@/lib/dates";
import { badgesFrom } from "@/lib/nav-badges";
import { isWorkingDay, toDateKey } from "@/lib/workdays";
import { loadCalendar } from "@/server/services/calendar";
import { getSetting } from "@/server/services/settings";
import { KEY, POLICY } from "@/server/cache/keys";
import { cached } from "@/server/cache/memory";
import { ensureCacheSync, signalUserNotifications } from "@/server/cache/signals";

export interface NotifyInput {
  userId: string;
  type: NotificationType;
  title: string;
  body: string;
  link?: string | null;
  priority?: NotificationPriority;
  eventId?: string | null;
}

/** Internal — called by event handlers and jobs, never directly from the UI. */
export async function notify(db: Db, input: NotifyInput, now: Date = new Date()) {
  const user = await db.user.findUnique({
    where: { id: input.userId },
    select: { status: true, quietHoursStart: true, quietHoursEnd: true },
  });
  if (!user || user.status !== "active") return null;

  const def = NOTIFICATION_TYPES[input.type];
  const pref = await db.notificationPreference.findUnique({
    where: { userId_type: { userId: input.userId, type: input.type } },
  });
  const priority = input.priority ?? "normal";
  const inApp = def.mandatory || priority === "urgent" || (pref?.inApp ?? true);
  const email = pref?.email ?? def.emailByDefault;
  if (!inApp && !email) return null;

  const notification = await db.notification.create({
    data: {
      userId: input.userId,
      type: input.type,
      title: input.title,
      body: input.body,
      link: input.link ?? null,
      priority,
      eventId: input.eventId ?? null,
      // Email-only preference: the row exists for the delivery, already read in-app.
      readAt: inApp ? null : now,
    },
  });
  // The bell and open notification streams update when this commits (E-51).
  if (inApp) await signalUserNotifications(db, input.userId);

  if (email) {
    const quietEnd =
      priority === "urgent" ? null : quietHoursEnd(now, user.quietHoursStart, user.quietHoursEnd, TIME_ZONE);
    await db.notificationDelivery.create({
      data: { notificationId: notification.id, channel: "email", scheduledFor: quietEnd ?? now },
    });
  }
  return notification;
}

// ─── Notification centre (own notifications only) ────────────────────────────

const OWN = { entityType: "Notification" };

export async function listMyNotifications(actor: Actor, opts: { unreadOnly?: boolean; take?: number } = {}) {
  const user = await requireHuman(actor, { ...OWN, action: "notification.list" });
  return prisma.notification.findMany({
    where: { userId: user.userId, ...(opts.unreadOnly ? { readAt: null } : {}) },
    orderBy: { createdAt: "desc" },
    take: Math.min(opts.take ?? 50, 200),
  });
}

/** Shown on every page and pushed to open streams: cached per user, invalidated by every change to their notifications. */
export async function unreadCount(actor: Actor): Promise<number> {
  const user = await requireHuman(actor, { ...OWN, action: "notification.count" });
  ensureCacheSync();
  // The key is scoped to the signed-in user — one user's count can never answer another's request.
  return cached(KEY.unread(user.userId), POLICY.unread(user.userId), () =>
    prisma.notification.count({ where: { userId: user.userId, readAt: null } }),
  );
}

/**
 * E-86: the signed-in person's unread notifications per sidebar module (the module each one's link opens). Not
 * cached: it is read when the page loads and when the bell's live count changes, so it can never lag the bell.
 */
export async function unreadByModule(actor: Actor): Promise<Record<string, number>> {
  const user = await requireHuman(actor, { ...OWN, action: "notification.count" });
  const rows = await prisma.notification.groupBy({
    by: ["link"],
    where: { userId: user.userId, readAt: null },
    _count: { _all: true },
  });
  return badgesFrom(rows.map((r) => ({ link: r.link, count: r._count._all })));
}

export async function markRead(actor: Actor, id: string, now: Date = new Date()) {
  const user = await requireHuman(actor, { ...OWN, action: "notification.read", entityId: id });
  const res = await prisma.notification.updateMany({
    where: { id, userId: user.userId, readAt: null },
    data: { readAt: now },
  });
  if (res.count === 0) {
    const exists = await prisma.notification.findFirst({ where: { id, userId: user.userId }, select: { id: true } });
    if (!exists) throw new NotFoundError("Notification not found.");
    return;
  }
  await signalUserNotifications(prisma, user.userId);
}

export async function markAllRead(actor: Actor, now: Date = new Date()) {
  const user = await requireHuman(actor, { ...OWN, action: "notification.read_all" });
  const res = await prisma.notification.updateMany({
    where: { userId: user.userId, readAt: null },
    data: { readAt: now },
  });
  if (res.count) await signalUserNotifications(prisma, user.userId);
}

// ─── Preferences ─────────────────────────────────────────────────────────────

export async function getMyPreferences(actor: Actor) {
  const user = await requireHuman(actor, { entityType: "NotificationPreference", action: "preference.view" });
  const [prefs, me] = await Promise.all([
    prisma.notificationPreference.findMany({ where: { userId: user.userId } }),
    prisma.user.findUniqueOrThrow({
      where: { id: user.userId },
      select: { quietHoursStart: true, quietHoursEnd: true },
    }),
  ]);
  const types = (Object.keys(NOTIFICATION_TYPES) as NotificationType[]).map((type) => {
    const def = NOTIFICATION_TYPES[type];
    const p = prefs.find((x) => x.type === type);
    return { type, ...def, inApp: def.mandatory || (p?.inApp ?? true), email: p?.email ?? def.emailByDefault };
  });
  return { types, quietHoursStart: me.quietHoursStart, quietHoursEnd: me.quietHoursEnd };
}

export async function setMyPreference(actor: Actor, type: string, channels: { inApp: boolean; email: boolean }) {
  const user = await requireHuman(actor, { entityType: "NotificationPreference", action: "preference.update" });
  if (!isNotificationType(type)) throw new ValidationError("Unknown notification type.");
  const def = NOTIFICATION_TYPES[type];
  const inApp = def.mandatory ? true : channels.inApp;
  await prisma.notificationPreference.upsert({
    where: { userId_type: { userId: user.userId, type } },
    create: { userId: user.userId, type, inApp, email: channels.email },
    update: { inApp, email: channels.email },
  });
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

export async function setMyQuietHours(actor: Actor, start: string | null, end: string | null) {
  const user = await requireHuman(actor, { entityType: "User", action: "quiet_hours.update" });
  if ((start && !HHMM.test(start)) || (end && !HHMM.test(end))) throw new ValidationError("Use HH:mm (24-hour).");
  if (!!start !== !!end) throw new ValidationError("Set both a start and an end, or neither.");
  await prisma.user.update({
    where: { id: user.userId },
    data: { quietHoursStart: start || null, quietHoursEnd: end || null },
  });
}

// ─── Jobs ────────────────────────────────────────────────────────────────────

export interface DeliveryReport {
  sent: number;
  failed: number;
  skipped: number;
}

const MAX_EMAIL_ATTEMPTS = 5;

/** Job: send due email deliveries. Without a transport, deliveries are marked skipped (shown on /admin). */
export async function deliverPendingEmails(
  now: Date = new Date(),
  mailer: Mailer | null = configuredMailer(),
): Promise<DeliveryReport> {
  const due = await prisma.notificationDelivery.findMany({
    where: { status: "pending", channel: "email", scheduledFor: { lte: now } },
    include: { notification: { include: { user: { select: { email: true, status: true } } } } },
    orderBy: { scheduledFor: "asc" },
    take: 100,
  });
  const report: DeliveryReport = { sent: 0, failed: 0, skipped: 0 };
  for (const d of due) {
    if (!mailer || d.notification.user.status !== "active") {
      await prisma.notificationDelivery.update({
        where: { id: d.id },
        data: { status: "skipped", error: mailer ? "user deactivated" : "no email transport configured (SMTP_URL)" },
      });
      report.skipped++;
      continue;
    }
    const appUrl = process.env.APP_URL ?? "";
    try {
      await mailer.send({
        to: d.notification.user.email,
        subject: d.notification.title,
        text: [d.notification.body, d.notification.link ? `${appUrl}${d.notification.link}` : ""]
          .filter(Boolean)
          .join("\n\n"),
      });
      await prisma.notificationDelivery.update({
        where: { id: d.id },
        data: { status: "sent", sentAt: now, attempts: { increment: 1 }, error: null },
      });
      report.sent++;
    } catch (e) {
      const attempts = d.attempts + 1;
      await prisma.notificationDelivery.update({
        where: { id: d.id },
        data: {
          attempts,
          error: (e as Error).message.slice(0, 500),
          status: attempts >= MAX_EMAIL_ATTEMPTS ? "failed" : "pending",
          // Exponential back-off: 2, 4, 8, 16 minutes.
          scheduledFor: new Date(now.getTime() + 2 ** attempts * 60_000),
        },
      });
      report.failed++;
    }
  }
  return report;
}

/**
 * Job: the 07:30 daily digest (5.7), on working days only. Sections grow with
 * each milestone (tasks, overdue and meetings join in M3); M1 covers approvals
 * waiting and unread notifications. Users with nothing to report get nothing.
 */
export async function sendDailyDigests(now: Date = new Date()): Promise<number> {
  const digest = await getSetting(prisma, "notifications.digest");
  if (!digest.enabled) return 0;
  const cal = await loadCalendar(prisma);
  const today = toDateKey(now, TIME_ZONE);
  if (!isWorkingDay(today, cal)) return 0;
  if (localTime(now) < digest.time) return 0;

  const users = await prisma.user.findMany({ where: { status: "active" }, select: { id: true } });
  let sent = 0;
  for (const u of users) {
    const already = await prisma.notification.findFirst({
      where: { userId: u.id, type: "digest.daily", createdAt: { gte: new Date(now.getTime() - 20 * 3600_000) } },
      select: { id: true },
    });
    if (already) continue;
    const [approvals, unread] = await Promise.all([
      prisma.approvalRequest.count({ where: { ownerId: u.id, status: "pending" } }),
      prisma.notification.count({ where: { userId: u.id, readAt: null } }),
    ]);
    if (approvals === 0 && unread === 0) continue;
    const lines = [
      approvals ? `${approvals} approval${approvals === 1 ? "" : "s"} waiting for your decision.` : null,
      unread ? `${unread} unread notification${unread === 1 ? "" : "s"}.` : null,
    ].filter(Boolean);
    const created = await notify(
      prisma,
      {
        userId: u.id,
        type: "digest.daily",
        title: "Your day in BIZmaster OS",
        body: lines.join(" "),
        link: approvals ? "/approvals" : "/notifications",
      },
      now,
    );
    if (created) sent++;
  }
  return sent;
}
