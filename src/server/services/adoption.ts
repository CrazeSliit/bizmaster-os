/**
 * Setup & adoption centre (ADP-01..08) and system health (Ch.10).
 *
 *  • ADP-01 maturity level computed from facts, not ticked by hand
 *  • ADP-02/03 the first-30-days checklist and the decide / start / review cards
 *  • ADP-04 the 16-week rollout tracker; ADP-05 the risk register (review date → task)
 *  • ADP-06 tool inventory — a new tool needs the Owner's approval
 *  • ADP-07 feedback (anonymous allowed) and usage per person
 *  • ADP-08 the 90-day success measures
 *  • system health: the five KPIs against editable targets, 12-week trend, restore tests
 */
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma, type Tx } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { hasArea, requireArea, requireHuman, requireOwner } from "@/server/policies/access";
import type { Actor } from "@/server/policies/actor";
import { requestApproval } from "@/server/services/approvals";
import { loadCalendar } from "@/server/services/calendar";
import { lastCeoDashboardLoad } from "@/server/services/command";
import { getSetting } from "@/server/services/settings";
import { createSystemTask } from "@/server/services/tasks";
import { getKpi } from "@/server/kpi/definitions";
import { kpiValue } from "@/server/kpi/cached";
import { weeklyTrend } from "@/server/kpi/snapshots";
import { TIME_ZONE } from "@/config/brand";
import { dateOnly, periodContaining, shiftPeriod } from "@/lib/periods";
import { addDaysToKey, addWorkingDays, toDateKey } from "@/lib/workdays";

export const MATURITY = ["Memory-based", "Tool-based", "Process-based", "Automated", "Insight-driven"] as const;
export const HEALTH_KPIS = [
  { key: "health.open_opps_complete", target: "openOppsComplete", direction: "up" },
  { key: "health.leads_contacted_1wd", target: "leadsContacted", direction: "up" },
  { key: "health.renewals_paid_on_time", target: "renewalsOnTime", direction: "up" },
  { key: "health.expenses_receipt_approval", target: "expensesComplete", direction: "up" },
  { key: "health.overdue_tasks_7d", target: "overdueTasks7d", direction: "down" },
] as const;

async function viewer(actor: Actor, action: string) {
  const ctx = { action, entityType: "Adoption" };
  const user = await requireHuman(actor, ctx);
  await requireArea(actor, "adoption", "limited", ctx);
  return user;
}

async function manager(actor: Actor, action: string, entityId?: string) {
  const ctx = { action, entityType: "Adoption", entityId };
  const user = await requireHuman(actor, ctx);
  await requireArea(actor, "adoption", "full", ctx);
  return user;
}

/** System health for a period: value, target, pass. */
export async function systemHealth(now: Date = new Date(), periodKind: "month" | "quarter" = "month") {
  const p = periodContaining(periodKind, now);
  // The five KPIs, the targets and the trend are independent: one round of queries.
  const [targets, values, trend] = await Promise.all([
    getSetting(prisma, "health.targets"),
    Promise.all(HEALTH_KPIS.map((h) => kpiValue(h.key, p, now))),
    weeklyTrend("health.overdue_tasks_7d", 12, now),
  ]);
  const rows = HEALTH_KPIS.map((h, i) => {
    const k = getKpi(h.key);
    const value = values[i];
    const target = targets[h.target];
    const ok = value === null ? null : h.direction === "up" ? value.gte(target) : value.lte(target);
    return {
      key: h.key,
      label: k.label,
      formula: k.formula,
      unit: k.unit,
      value: value?.toString() ?? null,
      target,
      direction: h.direction,
      ok,
    };
  });
  return { period: p, rows, trend };
}

/** ADP-01: the level the business has actually reached. */
export async function maturity(now: Date = new Date()) {
  const [users, records, renewals, sops, openOpps, completeOpps, rules, oldestRun, packs] = await Promise.all([
    prisma.user.count({ where: { status: "active" } }),
    Promise.all([prisma.task.count(), prisma.lead.count(), prisma.renewalItem.count()]).then(([t, l, r]) => t + l + r),
    prisma.renewalItem.count({ where: { deletedAt: null } }),
    prisma.sop.count({ where: { status: "published" } }),
    prisma.opportunity.count({ where: { deletedAt: null, stage: { notIn: ["WON", "LOST"] } } }),
    prisma.opportunity.count({
      where: {
        deletedAt: null,
        stage: { notIn: ["WON", "LOST"] },
        nextAction: { not: null },
        nextActionDueAt: { not: null },
      },
    }),
    prisma.automationRule.findMany({ where: { enabled: true, isSystem: true }, select: { id: true } }),
    prisma.automationRun.findFirst({ where: { status: "success" }, orderBy: { createdAt: "asc" } }),
    prisma.reviewPack.findMany({ where: { cadence: "monthly" }, select: { period: true } }),
  ]);
  const facts = {
    tools: users >= 2 && records > 0,
    process: renewals > 0 && sops >= 1 && (openOpps === 0 || completeOpps / openOpps >= 0.9),
    automated: rules.length >= 6 && !!oldestRun && now.getTime() - oldestRun.createdAt.getTime() >= 30 * 86400_000,
    insight: false,
  };
  if (facts.automated) {
    // One full quarter of clean data + its monthly packs.
    const lastQ = shiftPeriod(periodContaining("quarter", now), -1);
    const health = await systemHealth(new Date(lastQ.to.getTime() - 1000), "quarter");
    const months = [0, 1, 2].map(
      (i) => shiftPeriod(periodContaining("month", new Date(lastQ.from.getTime() + 86400_000)), i).key,
    );
    facts.insight =
      health.rows.every((r) => r.ok !== false) && months.every((m) => packs.some((pk) => pk.period === m));
  }
  let level = 1;
  if (facts.tools) level = 2;
  if (level === 2 && facts.process) level = 3;
  if (level === 3 && facts.automated) level = 4;
  if (level === 4 && facts.insight) level = 5;
  const skipping = level < 3 && packs.length > 0;
  return { level, name: MATURITY[level - 1], facts, skipping };
}

export async function adoptionOverview(actor: Actor, now: Date = new Date()) {
  const user = await viewer(actor, "adoption.view");
  // Checklist, maturity, inventory, detection and the 90-day measures are independent: one round of queries.
  const [[items, owners, m, tools, feedback], [allTwoFactor, renewals, sops, pipelineOk, importedTasks], measures] =
    await Promise.all([
      Promise.all([
        prisma.adoptionChecklistItem.findMany({ orderBy: [{ group: "asc" }, { sortOrder: "asc" }] }),
        prisma.user.findMany({
          where: { status: "active" },
          select: { id: true, name: true },
          orderBy: { name: "asc" },
        }),
        maturity(now),
        prisma.toolInventory.findMany({
          include: { owner: { select: { name: true } } },
          orderBy: [{ status: "asc" }, { name: "asc" }],
        }),
        hasArea(user, "adoption", "full")
          ? prisma.adoptionFeedback.findMany({ orderBy: { createdAt: "desc" }, take: 30 })
          : Promise.resolve([]),
      ]),
      // Some checklist items can be detected from the data.
      Promise.all([
        prisma.user.count({ where: { status: "active", twoFactor: null } }).then((n) => n === 0),
        prisma.renewalItem.count({ where: { deletedAt: null, kind: "domain" } }).then((n) => n > 0),
        prisma.sop.count({ where: { status: "published" } }).then((n) => n >= 3),
        prisma.opportunity.count().then((n) => n > 0),
        prisma.task.count({ where: { source: "import" } }).then((n) => n > 0),
      ]),
      ninetyDayMeasures(user, now),
    ]);
  const detected: Record<string, boolean> = {
    w1_2fa: allTwoFactor,
    w1_renewals_register: renewals,
    w1_tool_inventory: tools.length > 0,
    w3_first_sops: sops,
    w3_crm_import: pipelineOk,
    w3_move_tasks: importedTasks,
  };
  const names = new Map(owners.map((o) => [o.id, o.name]));
  return {
    items: items.map((i) => ({
      ...i,
      owner: i.ownerId ? (names.get(i.ownerId) ?? null) : null,
      detected: detected[i.key] ?? null,
    })),
    owners,
    maturity: m,
    tools,
    feedback,
    measures,
  };
}

/** ADP-08 */
async function ninetyDayMeasures(user: Awaited<ReturnType<typeof viewer>>, now: Date) {
  const since = new Date(now.getTime() - 90 * 86400_000);
  const [lapsed, lateTasks, openOpps, completeOpps, docs, compliant] = await Promise.all([
    prisma.renewalEvent.count({ where: { stage: "lapsed", createdAt: { gte: since } } }),
    prisma.task.count({ where: { deletedAt: null, status: { in: ["open", "in_progress"] }, dueAt: { lt: now } } }),
    prisma.opportunity.count({ where: { deletedAt: null, stage: { notIn: ["WON", "LOST"] } } }),
    prisma.opportunity.count({
      where: {
        deletedAt: null,
        stage: { notIn: ["WON", "LOST"] },
        nextAction: { not: null },
        nextActionDueAt: { not: null },
      },
    }),
    prisma.documentLink.count({ where: { docType: { not: "folder" } } }),
    prisma.documentLink.count({ where: { docType: { not: "folder" }, namingCompliant: true } }),
  ]);
  // The CEO dashboard's last real load (this process) — measured where it happens, not by running it again here.
  const last = user.isOwner ? lastCeoDashboardLoad() : null;
  const dashboardMs = last?.ms ?? null;
  return [
    { label: "Missed renewals (90 days)", value: String(lapsed), ok: lapsed === 0, goal: "0" },
    { label: "Overdue tasks and deadlines now", value: String(lateTasks), ok: lateTasks === 0, goal: "0" },
    {
      label: "Open deals with a next action",
      value: openOpps ? `${Math.round((completeOpps / openOpps) * 100)}%` : "—",
      ok: openOpps === 0 || completeOpps === openOpps,
      goal: "100%",
    },
    {
      label: "Documents found in one place (correctly named)",
      value: docs ? `${compliant} of ${docs}` : "—",
      ok: docs > 0 && compliant === docs,
      goal: "all",
    },
    {
      label: "Time for the owner to see today's priorities",
      value:
        dashboardMs === null ? "— open the CEO dashboard to measure" : `${(dashboardMs / 1000).toFixed(1)} s to load`,
      ok: dashboardMs === null ? null : dashboardMs < 2000,
      goal: "≤ 5 min (loads < 2 s)",
    },
  ];
}

export async function setChecklistItem(
  actor: Actor,
  id: string,
  input: { done?: boolean; ownerId?: string | null; notes?: string },
) {
  const user = await manager(actor, "adoption.checklist", id);
  const item = await prisma.adoptionChecklistItem.findUnique({ where: { id } });
  if (!item) throw new NotFoundError("Checklist item not found.");
  return prisma.$transaction(async (tx) => {
    const u = await tx.adoptionChecklistItem.update({
      where: { id },
      data: {
        ...(input.done !== undefined
          ? { done: input.done, doneAt: input.done ? new Date() : null, doneById: input.done ? user.userId : null }
          : {}),
        ...(input.ownerId !== undefined ? { ownerId: input.ownerId } : {}),
        ...(input.notes !== undefined ? { notes: input.notes || null } : {}),
      },
    });
    await writeAudit(tx, {
      actor,
      action: "adoption.checklist",
      entityType: "AdoptionChecklistItem",
      entityId: id,
      after: input,
    });
    return u;
  });
}

export const toolInput = z.object({
  name: z.string().trim().min(2).max(120),
  reason: z.string().trim().min(5, "Why is it needed?").max(500),
  dataStored: z.string().trim().min(3, "What data does it hold?").max(500),
  sorCategory: z.string().trim().min(2).max(40),
  ownerId: z.string().min(1),
});

/** ADP-06: a new tool goes to the Owner; the Owner's own entry is recorded directly. */
export async function addTool(actor: Actor, raw: z.input<typeof toolInput>, existing = false, now: Date = new Date()) {
  const user = await viewer(actor, "tool.add");
  const p = toolInput.safeParse(raw);
  if (!p.success) throw new ValidationError(p.error.issues[0]?.message ?? "Invalid tool");
  const direct = existing && hasArea(user, "adoption", "full");
  const tool = await prisma.$transaction(async (tx) => {
    const t = await tx.toolInventory.create({
      data: { ...p.data, status: direct || user.isOwner ? "in_use" : "requested" },
    });
    await writeAudit(tx, {
      actor,
      action: direct ? "tool.record" : "tool.request",
      entityType: "ToolInventory",
      entityId: t.id,
      after: p.data,
    });
    return t;
  });
  if (tool.status === "requested") {
    const approval = await requestApproval(
      actor,
      {
        type: "tool_request",
        subjectType: "ToolInventory",
        subjectId: tool.id,
        title: `New tool: ${tool.name}`,
        reason: `${tool.reason} — holds: ${tool.dataStored}`,
      },
      now,
    );
    return prisma.toolInventory.update({ where: { id: tool.id }, data: { approvalRequestId: approval.id } });
  }
  return tool;
}

export async function applyToolDecision(tx: Tx, toolId: string, approved: boolean) {
  await tx.toolInventory.updateMany({
    where: { id: toolId, status: "requested" },
    data: { status: approved ? "in_use" : "rejected" },
  });
}

export async function retireTool(actor: Actor, id: string) {
  await manager(actor, "tool.retire", id);
  return prisma.$transaction(async (tx) => {
    const t = await tx.toolInventory.update({ where: { id }, data: { status: "retired" } });
    await writeAudit(tx, { actor, action: "tool.retire", entityType: "ToolInventory", entityId: id });
    return t;
  });
}

/** ADP-07 — anonymous feedback stores no user id. */
export async function submitFeedback(actor: Actor, input: { message: string; rating?: number; anonymous?: boolean }) {
  const user = await requireHuman(actor, { action: "feedback.submit", entityType: "AdoptionFeedback" });
  if (input.message.trim().length < 5)
    throw new ValidationError("Tell us a little more (at least 5 characters).", { message: "Required" });
  if (input.rating !== undefined && (input.rating < 1 || input.rating > 5))
    throw new ValidationError("Rate from 1 to 5.");
  return prisma.adoptionFeedback.create({
    data: {
      message: input.message.trim().slice(0, 2000),
      rating: input.rating ?? null,
      userId: input.anonymous ? null : user.userId,
    },
  });
}

/** ADP-07: logins, records created and tasks closed per person (last 30 days). */
export async function usageByUser(actor: Actor, now: Date = new Date()) {
  await manager(actor, "adoption.usage");
  const since = new Date(now.getTime() - 30 * 86400_000);
  const users = await prisma.user.findMany({
    where: { status: "active" },
    select: { id: true, name: true, lastLoginAt: true },
    orderBy: { name: "asc" },
  });
  const [sessions, created, closed] = await Promise.all([
    prisma.session.groupBy({ by: ["userId"], where: { createdAt: { gte: since } }, _count: { _all: true } }),
    prisma.auditLog.groupBy({
      by: ["actorId"],
      where: { at: { gte: since }, outcome: "success", action: { endsWith: ".create" } },
      _count: { _all: true },
    }),
    prisma.task.groupBy({
      by: ["ownerId"],
      where: { completedAt: { gte: since }, status: "done" },
      _count: { _all: true },
    }),
  ]);
  return users.map((u) => ({
    ...u,
    logins: sessions.find((s) => s.userId === u.id)?._count._all ?? 0,
    created: created.find((c) => c.actorId === u.id)?._count._all ?? 0,
    tasksClosed: closed.find((c) => c.ownerId === u.id)?._count._all ?? 0,
  }));
}

// ─── Rollout (ADP-04) and risks (ADP-05) ─────────────────────────────────────

export async function rollout(actor: Actor, now: Date = new Date()) {
  await viewer(actor, "rollout.view");
  const [phases, settings] = await Promise.all([
    prisma.rolloutPhase.findMany({
      include: { deliverables: true },
      orderBy: [{ weekStart: "asc" }, { sortOrder: "asc" }],
    }),
    getSetting(prisma, "adoption.rollout"),
  ]);
  const start = settings.startDate || null;
  const week = start
    ? Math.floor((dateOnly(toDateKey(now, TIME_ZONE)).getTime() - dateOnly(start).getTime()) / (7 * 86400_000)) + 1
    : null;
  return {
    start,
    week,
    phases: phases.map((p) => ({
      ...p,
      startsOn: start ? addDaysToKey(start, (p.weekStart - 1) * 7) : null,
      endsOn: start ? addDaysToKey(start, p.weekEnd * 7 - 1) : null,
      done: p.deliverables.filter((d) => d.done).length,
    })),
  };
}

export async function setDeliverable(actor: Actor, id: string, input: { done?: boolean; ownerId?: string | null }) {
  await manager(actor, "rollout.deliverable", id);
  return prisma.$transaction(async (tx) => {
    const d = await tx.rolloutDeliverable.update({
      where: { id },
      data: {
        ...(input.done !== undefined ? { done: input.done, doneAt: input.done ? new Date() : null } : {}),
        ...(input.ownerId !== undefined ? { ownerId: input.ownerId } : {}),
      },
    });
    await writeAudit(tx, {
      actor,
      action: "rollout.deliverable",
      entityType: "RolloutDeliverable",
      entityId: id,
      after: input,
    });
    return d;
  });
}

export const riskInput = z.object({
  status: z.enum(["open", "monitoring", "closed"]),
  ownerId: z.string().optional(),
  mitigation: z.string().trim().min(5).max(2000),
  reviewDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .or(z.literal("")),
});

export async function updateRisk(actor: Actor, id: string, raw: z.input<typeof riskInput>) {
  await manager(actor, "risk.update", id);
  const p = riskInput.safeParse(raw);
  if (!p.success) throw new ValidationError(p.error.issues[0]?.message ?? "Invalid risk");
  if (p.data.status !== "closed" && !p.data.reviewDate)
    throw new ValidationError("An open risk needs a review date.", { reviewDate: "Required" });
  return prisma.$transaction(async (tx) => {
    const r = await tx.risk.update({
      where: { id },
      data: {
        status: p.data.status,
        ownerId: p.data.ownerId || null,
        mitigation: p.data.mitigation,
        reviewDate: p.data.reviewDate ? dateOnly(p.data.reviewDate) : null,
      },
    });
    await writeAudit(tx, { actor, action: "risk.update", entityType: "Risk", entityId: id, after: p.data });
    return r;
  });
}

export async function listRisks(actor: Actor) {
  await viewer(actor, "risk.list");
  const risks = await prisma.risk.findMany({ orderBy: [{ status: "asc" }, { title: "asc" }] });
  const owners = new Map(
    (
      await prisma.user.findMany({
        where: { id: { in: risks.map((r) => r.ownerId).filter((x): x is string => !!x) } },
        select: { id: true, name: true },
      })
    ).map((u) => [u.id, u.name]),
  );
  return risks.map((r) => ({ ...r, owner: r.ownerId ? (owners.get(r.ownerId) ?? null) : null }));
}

/** ADP-05: a risk past its review date → a task to its owner (or the Owner). */
export async function runRiskReviews(now: Date = new Date()): Promise<{ tasks: number }> {
  const today = toDateKey(now, TIME_ZONE);
  const due = await prisma.risk.findMany({
    where: { status: { not: "closed" }, reviewDate: { lte: dateOnly(today) } },
  });
  if (!due.length) return { tasks: 0 };
  const cal = await loadCalendar();
  const owner = await prisma.user.findFirst({
    where: { status: "active", roles: { some: { role: { key: "owner" } } } },
    orderBy: { createdAt: "asc" },
  });
  let tasks = 0;
  await prisma.$transaction(async (tx) => {
    for (const r of due) {
      const ownerId = r.ownerId ?? owner?.id;
      if (!ownerId) continue;
      if (
        await createSystemTask(tx, {
          sourceKey: `risk:${r.id}:review:${r.reviewDate!.toISOString().slice(0, 10)}`,
          source: "adoption",
          title: `Review the risk "${r.title}" — is the mitigation working?`,
          ownerId,
          dueAt: addWorkingDays(now, 3, cal),
          relatedEntityType: "Risk",
          relatedEntityId: r.id,
          link: "/adoption/risks",
        })
      )
        tasks++;
    }
  });
  return { tasks };
}

// ─── Restore tests (AUT-16, 11.4) ────────────────────────────────────────────

export async function recordRestoreTest(
  actor: Actor,
  input: { testedOn: string; result: "pass" | "fail"; notes: string },
) {
  const user = await manager(actor, "restore_test.record");
  if (!user.isAdmin) throw new ForbiddenError("Admins record restore tests.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.testedOn))
    throw new ValidationError("Pick the test date.", { testedOn: "Invalid" });
  if (input.notes.trim().length < 10)
    throw new ValidationError("Describe what was restored and checked.", { notes: "Required" });
  const months = 6;
  const next = new Date(dateOnly(input.testedOn));
  next.setUTCMonth(next.getUTCMonth() + months);
  return prisma.$transaction(async (tx) => {
    const t = await tx.restoreTest.create({
      data: {
        testedAt: new Date(`${input.testedOn}T12:00:00+05:30`),
        testedById: user.userId,
        result: input.result,
        notes: input.notes.trim(),
        nextDueAt: input.result === "pass" ? next : dateOnly(addDaysToKey(input.testedOn, 7)),
      },
    });
    await tx.task.updateMany({
      where: { sourceKey: { startsWith: "restore-test:" }, status: { in: ["open", "in_progress"] } },
      data: { status: "done", completedAt: new Date() },
    });
    await writeAudit(tx, {
      actor,
      action: "restore_test.record",
      entityType: "RestoreTest",
      entityId: t.id,
      after: { result: input.result },
    });
    return t;
  });
}

export async function healthPage(actor: Actor, now: Date = new Date()) {
  await viewer(actor, "health.view");
  const [health, quarter, tests, backups, targets] = await Promise.all([
    systemHealth(now, "month"),
    systemHealth(now, "quarter"),
    prisma.restoreTest.findMany({ orderBy: { testedAt: "desc" }, take: 6 }),
    prisma.backupLog.findMany({ orderBy: { startedAt: "desc" }, take: 10 }),
    getSetting(prisma, "health.targets"),
  ]);
  return { health, quarter, tests, backups, targets };
}

export async function updateHealthTargets(actor: Actor, raw: Record<string, number>) {
  await requireOwner(actor, { action: "health.targets", entityType: "Setting" });
  const { readSetting, updateSetting } = await import("@/server/services/settings");
  const current = await readSetting(prisma, "health.targets");
  return updateSetting(actor, "health.targets", { ...current.value, ...raw } as Prisma.InputJsonValue, current.version);
}
