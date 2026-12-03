/**
 * Rules that run on the calendar rather than on a record:
 *  AUT-2  meeting completed → prompt the organiser to log the outcome; remind after 1 working day
 *  AUT-13 quarter start    → access review, Drive clean-up and management review prep
 *                            (the subscription audit has its own job, REN-04)
 *  AUT-14 month end        → close the month (Finance) and review the monthly pack (Owner)
 *  AUT-16 restore test due → every 6 months, a task to the admins
 * They only create tasks, reminders and notifications (P-4).
 */
import { prisma } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { loadCalendar } from "@/server/services/calendar";
import { notify } from "@/server/services/notifications";
import { createSystemTask } from "@/server/services/tasks";
import { getRuleConfig } from "@/server/automation/config";
import { TIME_ZONE } from "@/config/brand";
import { periodContaining, shiftPeriod } from "@/lib/periods";
import { addDaysToKey, addWorkingDays, seekWorkingDay, toDateKey } from "@/lib/workdays";

const SYSTEM = { kind: "system", job: "automation" } as const;

async function usersWithRole(roleKeys: string[]) {
  return prisma.user.findMany({
    where: { status: "active", roles: { some: { role: { key: { in: roleKeys } } } } },
    select: { id: true },
  });
}

/** AUT-2 */
export async function runMeetingPrompts(now: Date = new Date()): Promise<{ prompts: number; reminders: number }> {
  const cfg = await getRuleConfig(prisma, "AUT-2");
  const promptAfterHours = Number(cfg.promptAfterHours ?? 1);
  const remindAfterWorkingDays = Number(cfg.remindAfterWorkingDays ?? 1);
  const cal = await loadCalendar();
  const since = new Date(now.getTime() - 14 * 86400_000);
  const meetings = await prisma.activity.findMany({
    where: { type: { in: ["meeting", "visit"] }, occurredAt: { gte: since, lte: now }, outcome: null, notes: null },
    include: { company: { select: { name: true } } },
  });
  let prompts = 0;
  let reminders = 0;
  for (const m of meetings) {
    const endsAt = new Date(m.occurredAt.getTime() + (m.durationMinutes ?? 60) * 60_000);
    if (now.getTime() < endsAt.getTime() + promptAfterHours * 3600_000) continue;
    await prisma.$transaction(async (tx) => {
      const task = await createSystemTask(tx, {
        sourceKey: `activity:${m.id}:log-outcome`,
        source: "automation",
        title: `Log the outcome of "${m.subject}" with ${m.company.name}: notes, next action and due date`,
        ownerId: m.ownerId,
        dueAt: addWorkingDays(endsAt, remindAfterWorkingDays, cal),
        relatedEntityType: "Activity",
        relatedEntityId: m.id,
        link: m.opportunityId ? `/crm/opportunities/${m.opportunityId}` : `/crm/companies/${m.companyId}`,
      });
      if (task) {
        prompts++;
        return;
      }
      const open = await tx.task.findFirst({
        where: { sourceKey: `activity:${m.id}:log-outcome`, status: { in: ["open", "in_progress"] } },
      });
      if (!open || now < addWorkingDays(endsAt, remindAfterWorkingDays, cal)) return;
      const key = `activity:${m.id}:log-reminder`;
      if (await tx.reminder.findUnique({ where: { sourceKey: key } })) return;
      await tx.reminder.create({
        data: {
          userId: m.ownerId,
          title: `Still not logged: ${m.subject}`.slice(0, 200),
          remindAt: now,
          sentAt: now,
          sourceKey: key,
          link: `/tasks?focus=${open.id}`,
          relatedEntityType: "Activity",
          relatedEntityId: m.id,
        },
      });
      await notify(
        tx,
        {
          userId: m.ownerId,
          type: "reminder",
          title: "Meeting outcome not logged",
          body: `${m.subject} with ${m.company.name} — log the notes and the next action.`,
          link: `/tasks?focus=${open.id}`,
        },
        now,
      );
      reminders++;
    });
  }
  return { prompts, reminders };
}

/** AUT-13 — on the first working day of a quarter. */
export async function runQuarterStart(now: Date = new Date()): Promise<{ tasks: number }> {
  const cal = await loadCalendar();
  const q = periodContaining("quarter", now);
  const firstWorking = seekWorkingDay(q.fromKey, cal, 1);
  const today = toDateKey(now, TIME_ZONE);
  // Catch up within the first two weeks if the worker was down on the day.
  if (today < firstWorking || today > addDaysToKey(firstWorking, 14)) return { tasks: 0 };
  const [owners, admins] = await Promise.all([usersWithRole(["owner"]), usersWithRole(["admin_ops"])]);
  const dueAt = addWorkingDays(now, 5, cal);
  let tasks = 0;
  await prisma.$transaction(async (tx) => {
    for (const o of owners) {
      if (
        await createSystemTask(tx, {
          sourceKey: `quarter:${q.key}:access-review:${o.id}`,
          source: "automation",
          title: `${q.label}: review who has access to what (SEC-S6)`,
          ownerId: o.id,
          dueAt,
          type: "strategic",
          link: "/admin/users",
        })
      )
        tasks++;
      if (
        await createSystemTask(tx, {
          sourceKey: `quarter:${q.key}:management-review:${o.id}`,
          source: "automation",
          title: `${q.label}: prepare the quarterly management review (strategy, targets, pricing, staff)`,
          ownerId: o.id,
          dueAt,
          type: "strategic",
          link: "/reviews",
        })
      )
        tasks++;
    }
    for (const a of admins.length ? admins : owners) {
      if (
        await createSystemTask(tx, {
          sourceKey: `quarter:${q.key}:drive-cleanup:${a.id}`,
          source: "automation",
          title: `${q.label}: Drive clean-up — misnamed files, orphan folders, ex-staff sharing`,
          ownerId: a.id,
          dueAt,
          link: "/docs",
        })
      )
        tasks++;
    }
    if (tasks)
      await writeAudit(tx, {
        actor: SYSTEM,
        action: "automation.quarter_start",
        entityType: "AutomationRule",
        entityId: "AUT-13",
        meta: { quarter: q.key, tasks },
      });
  });
  return { tasks };
}

/** AUT-14 — on the first working day after a month ends. */
export async function runMonthEnd(now: Date = new Date()): Promise<{ tasks: number }> {
  const cal = await loadCalendar();
  const thisMonth = periodContaining("month", now);
  const firstWorking = seekWorkingDay(thisMonth.fromKey, cal, 1);
  const today = toDateKey(now, TIME_ZONE);
  if (today < firstWorking) return { tasks: 0 };
  const last = shiftPeriod(thisMonth, -1);
  const close = await prisma.monthClose.findUnique({ where: { period: last.key } });
  if (close?.status === "closed") return { tasks: 0 };
  const [finance, owners] = await Promise.all([usersWithRole(["finance"]), usersWithRole(["owner"])]);
  const dueAt = addWorkingDays(now, 5, cal);
  let tasks = 0;
  await prisma.$transaction(async (tx) => {
    for (const f of finance.length ? finance : owners) {
      if (
        await createSystemTask(tx, {
          sourceKey: `month:${last.key}:close:${f.id}`,
          source: "automation",
          title: `Close ${last.label}: receipts, reconciliation, collections`,
          ownerId: f.id,
          dueAt,
          priority: "high",
          link: `/finance/month-close?period=${last.key}`,
        })
      )
        tasks++;
    }
    for (const o of owners) {
      if (
        await createSystemTask(tx, {
          sourceKey: `month:${last.key}:review:${o.id}`,
          source: "automation",
          title: `Review ${last.label}: P&L, cash flow and the monthly pack`,
          ownerId: o.id,
          dueAt,
          type: "monthly",
          link: "/reviews",
        })
      )
        tasks++;
    }
    if (tasks)
      await writeAudit(tx, {
        actor: SYSTEM,
        action: "automation.month_end",
        entityType: "AutomationRule",
        entityId: "AUT-14",
        meta: { month: last.key, tasks },
      });
  });
  return { tasks };
}

/** AUT-16 — a restore test every N months (default 6). */
export async function runRestoreTestReminder(now: Date = new Date()): Promise<{ tasks: number }> {
  const cfg = await getRuleConfig(prisma, "AUT-16");
  const months = Number(cfg.everyMonths ?? 6);
  const last = await prisma.restoreTest.findFirst({ orderBy: { testedAt: "desc" } });
  const today = toDateKey(now, TIME_ZONE);
  const dueKey = last ? last.nextDueAt.toISOString().slice(0, 10) : today;
  if (dueKey > today) return { tasks: 0 };
  const cal = await loadCalendar();
  const admins = await usersWithRole(["owner", "admin_ops"]);
  let tasks = 0;
  await prisma.$transaction(async (tx) => {
    for (const a of admins) {
      if (
        await createSystemTask(tx, {
          sourceKey: `restore-test:${dueKey}:${a.id}`,
          source: "automation",
          title: `Restore test due — restore last night's backup to a scratch database and record the result (every ${months} months)`,
          ownerId: a.id,
          dueAt: addWorkingDays(now, 5, cal),
          priority: "high",
          link: "/adoption/health",
        })
      )
        tasks++;
    }
  });
  return { tasks };
}
