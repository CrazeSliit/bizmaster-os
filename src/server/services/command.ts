/**
 * Command Centre (MGT-06, MGT-07, MGT-11, MGT-S2, MGT-S8).
 *
 *  • the Owner's CEO dashboard: the four top tiles, pipeline by stage, "Needs
 *    your attention", and the Today / This week / This month views
 *  • everybody else's My Day: their own Today / This week (P-5 — no one sees
 *    the CEO dashboard but the Owner)
 */
import type { OpportunityStage, Priority } from "@prisma/client";
import { prisma } from "@/server/db";
import { hasArea, requireHuman, requireOwner } from "@/server/policies/access";
import type { Actor, UserActor } from "@/server/policies/actor";
import { kpiValue } from "@/server/kpi/cached";
import { readKpis } from "@/server/kpi/snapshots";
import { CHART_GROUPS, OPEN_STAGES } from "@/lib/crm";
import { dec } from "@/lib/money";
import { dateOnly, periodContaining } from "@/lib/periods";

export interface AttentionItem {
  id: string;
  kind: "task" | "approval" | "opportunity" | "lead" | "renewal" | "proposal" | "invoice" | "milestone" | "ticket";
  title: string;
  detail?: string;
  href: string;
  dueAt: Date;
  priority: Priority;
}

const OPEN_TASK = { in: ["open", "in_progress"] as ("open" | "in_progress")[] };
const LIVE_RENEWAL = ["active", "reviewing", "budget_confirmed", "payment_prepared", "due", "lapsed"] as const;
const RANK: Record<Priority, number> = { urgent: 0, high: 1, normal: 2, low: 3 };

/** Overdue first, then by due date, then by priority. */
export function sortAttention(items: AttentionItem[], now: Date): AttentionItem[] {
  return [...items].sort((a, b) => {
    const ao = a.dueAt < now ? 0 : 1;
    const bo = b.dueAt < now ? 0 : 1;
    return ao - bo || a.dueAt.getTime() - b.dueAt.getTime() || RANK[a.priority] - RANK[b.priority];
  });
}

/** MGT-S2: anything overdue is shown at least as "high" (red dot). */
const escalate = (p: Priority, due: Date, now: Date): Priority =>
  due < now && (p === "normal" || p === "low") ? "high" : p;

export interface PipelineBar {
  label: string;
  stages: OpportunityStage[];
  count: number;
  /** LKR equivalent. */
  value: string;
  kind: "open" | "won" | "lost";
}

/** Open stages as they stand now; Won and Lost closed in the month (C-1 chart groups). */
export async function pipelineByStage(now: Date, ownerIds: string[] | null = null): Promise<PipelineBar[]> {
  const month = periodContaining("month", now);
  const opps = await prisma.opportunity.findMany({
    where: {
      deletedAt: null,
      ...(ownerIds ? { ownerId: { in: ownerIds } } : {}),
      OR: [
        { stage: { in: OPEN_STAGES } },
        { stage: { in: ["WON", "LOST"] }, closedAt: { gte: month.from, lt: month.to } },
      ],
    },
    select: { stage: true, potentialValue: true, fxRate: true, deal: { select: { finalValue: true, fxRate: true } } },
  });
  return CHART_GROUPS.map((g) => {
    const rows = opps.filter((o) => g.stages.includes(o.stage));
    const value = rows.reduce(
      (t, o) => t.plus(o.deal ? o.deal.finalValue.times(o.deal.fxRate) : (o.potentialValue ?? dec(0)).times(o.fxRate)),
      dec(0),
    );
    return {
      label: g.label,
      stages: g.stages,
      count: rows.length,
      value: value.toFixed(2),
      kind: g.stages.includes("WON") ? "won" : g.stages.includes("LOST") ? "lost" : "open",
    };
  });
}

async function attentionFor(user: UserActor, now: Date, scope: "all" | "mine"): Promise<AttentionItem[]> {
  const week = periodContaining("week", now);
  const horizon = week.to;
  const mine = scope === "mine";
  const crm = hasArea(user, "crm", "full");
  const renewalsArea = hasArea(user, "renewals", "limited");
  const finance = hasArea(user, "finance", "limited");
  const projects = hasArea(user, "projects", "limited");
  const none = Promise.resolve([]);

  // One round of queries instead of nine in a row — on a distant database every sequential query is a round trip.
  const [tasks, approvals, opps, leads, proposals, renewals, invoices, milestones, tickets] = await Promise.all([
    prisma.task.findMany({
      where: { deletedAt: null, status: OPEN_TASK, dueAt: { lt: horizon }, ...(mine ? { ownerId: user.userId } : {}) },
      include: { owner: { select: { name: true } } },
      orderBy: { dueAt: "asc" },
      take: 40,
    }),
    prisma.approvalRequest.findMany({
      where: { status: "pending", ...(mine ? { ownerId: user.userId } : {}) },
      orderBy: { createdAt: "asc" },
      take: 20,
    }),
    crm
      ? prisma.opportunity.findMany({
          where: {
            deletedAt: null,
            stage: { in: OPEN_STAGES },
            nextActionDueAt: { lt: horizon },
            ...(mine ? { ownerId: user.userId } : {}),
          },
          include: { company: { select: { name: true } } },
          orderBy: { nextActionDueAt: "asc" },
          take: 20,
        })
      : none,
    crm
      ? prisma.lead.findMany({
          where: {
            firstContactedAt: null,
            status: { not: "disqualified" },
            firstContactDueAt: { lt: horizon },
            ...(mine ? { ownerId: user.userId } : {}),
          },
          orderBy: { firstContactDueAt: "asc" },
          take: 20,
        })
      : none,
    crm
      ? prisma.proposal.findMany({
          where: {
            status: { in: ["sent", "viewed"] },
            followUpDueAt: { lt: horizon },
            ...(mine ? { ownerId: user.userId } : {}),
          },
          include: { opportunity: { select: { company: { select: { name: true } } } } },
          take: 20,
        })
      : none,
    renewalsArea
      ? prisma.renewalItem.findMany({
          where: {
            deletedAt: null,
            status: { in: [...LIVE_RENEWAL] },
            nextActionDueAt: { lt: horizon },
            ...(mine || user.access.renewals !== "full" ? { ownerId: user.userId } : {}),
          },
          orderBy: { nextActionDueAt: "asc" },
          take: 20,
        })
      : none,
    finance
      ? prisma.invoice.findMany({
          where: {
            status: { in: ["sent", "partly_paid", "overdue"] },
            dueDate: { lt: dateOnly(week.toKey) },
            ...(mine ? { ownerId: user.userId } : {}),
          },
          include: { company: { select: { name: true } } },
          take: 20,
        })
      : none,
    projects
      ? prisma.milestone.findMany({
          where: {
            status: { in: ["planned", "in_progress"] },
            dueDate: { lt: dateOnly(week.toKey) },
            ...(mine || user.access.projects !== "full" ? { ownerId: user.userId } : {}),
          },
          include: { project: { select: { id: true, name: true } } },
          take: 20,
        })
      : none,
    projects
      ? prisma.supportTicket.findMany({
          where: {
            status: { in: ["open", "in_progress"] },
            slaDueAt: { lt: horizon },
            ...(mine || user.access.projects !== "full" ? { assigneeId: user.userId } : {}),
          },
          take: 20,
        })
      : none,
  ]);

  const items: AttentionItem[] = [];
  for (const t of tasks) {
    items.push({
      id: t.id,
      kind: "task",
      title: t.title,
      detail: mine ? undefined : t.owner?.name,
      href: `/tasks?focus=${t.id}`,
      dueAt: t.dueAt!,
      priority: escalate(t.priority, t.dueAt!, now),
    });
  }
  for (const a of approvals) {
    const due = a.nextActionDueAt ?? a.createdAt;
    items.push({
      id: a.id,
      kind: "approval",
      title: `Approve: ${a.title}`,
      href: `/approvals?focus=${a.id}`,
      dueAt: due,
      priority: escalate(a.priority === "urgent" ? "urgent" : a.priority === "high" ? "high" : "normal", due, now),
    });
  }
  for (const o of opps) {
    items.push({
      id: o.id,
      kind: "opportunity",
      title: `${o.company.name}: ${o.nextAction ?? "next action"}`,
      href: `/crm/opportunities/${o.id}`,
      dueAt: o.nextActionDueAt!,
      priority: escalate(o.priority, o.nextActionDueAt!, now),
    });
  }
  for (const l of leads) {
    items.push({
      id: l.id,
      kind: "lead",
      title: `First contact: ${l.contactName}, ${l.companyName}`,
      href: l.opportunityId ? `/crm/opportunities/${l.opportunityId}` : "/crm/leads",
      dueAt: l.firstContactDueAt,
      priority: l.firstContactDueAt < now ? "urgent" : "high",
    });
  }
  for (const p of proposals) {
    items.push({
      id: p.id,
      kind: "proposal",
      title: `Follow up proposal ${p.number} v${p.revision} — ${p.opportunity.company.name}`,
      href: `/crm/proposals/${p.id}`,
      dueAt: p.followUpDueAt!,
      priority: escalate("normal", p.followUpDueAt!, now),
    });
  }
  for (const r of renewals) {
    items.push({
      id: r.id,
      kind: "renewal",
      title: `${r.name}: ${r.nextAction ?? "renewal action"}`,
      href: `/renewals/${r.id}`,
      dueAt: r.nextActionDueAt!,
      priority:
        r.status === "lapsed" ? "urgent" : r.status === "due" ? "high" : escalate("normal", r.nextActionDueAt!, now),
    });
  }
  for (const i of invoices) {
    const due = i.nextActionDueAt ?? i.dueDate;
    items.push({
      id: i.id,
      kind: "invoice",
      title: `Collect ${i.number ?? "invoice"} — ${i.company.name}`,
      href: `/finance/invoices/${i.id}`,
      dueAt: due,
      priority: i.status === "overdue" ? "high" : "normal",
    });
  }
  for (const m of milestones) {
    const due = m.nextActionDueAt ?? m.dueDate;
    items.push({
      id: m.id,
      kind: "milestone",
      title: `${m.project.name}: ${m.name}`,
      href: `/ops/projects/${m.project.id}`,
      dueAt: due,
      priority: escalate("normal", due, now),
    });
  }
  for (const t of tickets) {
    items.push({
      id: t.id,
      kind: "ticket",
      title: `Ticket ${t.number}: ${t.title}`,
      href: `/ops/support?focus=${t.id}`,
      dueAt: t.slaDueAt,
      priority: t.breachedAt ? "urgent" : t.priority,
    });
  }
  return sortAttention(items, now);
}

function approvalUrgency(a: { priority: string; nextActionDueAt: Date | null }, now: Date): number {
  if (a.priority === "urgent") return 0;
  if (a.nextActionDueAt && a.nextActionDueAt < now) return 1;
  return a.priority === "high" ? 2 : 3;
}

/** ADP-08 "time for the owner to see today's priorities": the last real CEO dashboard load in this process. */
let lastCeoLoad: { ms: number; at: Date } | null = null;
export function lastCeoDashboardLoad(): { ms: number; at: Date } | null {
  return lastCeoLoad;
}

/** MGT-06/07 — the Owner's home page. */
export async function ceoDashboard(actor: Actor, now: Date = new Date()) {
  const user = await requireOwner(actor, { action: "dashboard.ceo", entityType: "Dashboard" });
  const day = periodContaining("day", now);
  const week = periodContaining("week", now);
  const month = periodContaining("month", now);

  const started = Date.now();
  // Everything below is independent: one round of queries (on a distant database each sequential step costs a round trip).
  const [
    [overdueTasks, meetingsToday, pendingApprovals, renewals30, pipeline, attention, lapsed],
    [overdueList, invoicesDueToday, renewalsDueToday],
    [followUps, proposals, milestones, staffTasks, people, overdueGroups],
    [monthKpis, renewalsThisMonth],
    payable,
  ] = await Promise.all([
    Promise.all([
      prisma.task.count({ where: { deletedAt: null, status: OPEN_TASK, dueAt: { lt: now } } }),
      prisma.activity.findMany({
        where: { type: { in: ["meeting", "visit"] }, occurredAt: { gte: day.from, lt: day.to } },
        include: { company: { select: { name: true } }, owner: { select: { name: true } } },
        orderBy: { occurredAt: "asc" },
      }),
      prisma.approvalRequest.findMany({
        where: { status: "pending" },
        include: { requestedBy: { select: { name: true } } },
        orderBy: { createdAt: "asc" },
      }),
      kpiValue("renewals.due_30", day, now),
      pipelineByStage(now),
      attentionFor(user, now, "all"),
      prisma.renewalItem.findMany({
        where: { deletedAt: null, status: "lapsed" },
        select: { id: true, name: true, renewalDate: true },
      }),
    ]),
    // Today
    Promise.all([
      prisma.task.findMany({
        where: { deletedAt: null, status: OPEN_TASK, dueAt: { lt: day.to } },
        include: { owner: { select: { name: true } } },
        orderBy: { dueAt: "asc" },
        take: 15,
      }),
      prisma.invoice.findMany({
        where: { status: { in: ["sent", "partly_paid", "overdue"] }, dueDate: { lte: dateOnly(day.fromKey) } },
        include: { company: { select: { name: true } } },
        orderBy: { dueDate: "asc" },
        take: 15,
      }),
      prisma.renewalItem.findMany({
        where: { deletedAt: null, status: { in: [...LIVE_RENEWAL] }, renewalDate: { lte: dateOnly(day.fromKey) } },
        orderBy: { renewalDate: "asc" },
        take: 15,
      }),
    ]),
    // This week
    Promise.all([
      prisma.opportunity.findMany({
        where: { deletedAt: null, stage: { in: OPEN_STAGES }, nextActionDueAt: { gte: day.from, lt: week.to } },
        include: { company: { select: { name: true } }, owner: { select: { name: true } } },
        orderBy: { nextActionDueAt: "asc" },
        take: 20,
      }),
      prisma.proposal.findMany({
        where: {
          OR: [
            { status: { in: ["sent", "viewed"] } },
            { status: { in: ["draft", "internal_review"] }, nextActionDueAt: { lt: week.to } },
          ],
        },
        include: { opportunity: { select: { company: { select: { name: true } } } } },
        orderBy: { updatedAt: "desc" },
        take: 20,
      }),
      prisma.milestone.findMany({
        where: {
          status: { in: ["planned", "in_progress"] },
          dueDate: { gte: dateOnly(week.fromKey), lt: dateOnly(week.toKey) },
        },
        include: { project: { select: { id: true, name: true } } },
        orderBy: { dueDate: "asc" },
        take: 20,
      }),
      prisma.task.groupBy({
        by: ["ownerId"],
        where: { deletedAt: null, status: OPEN_TASK, dueAt: { lt: week.to }, ownerId: { not: null } },
        _count: { _all: true },
      }),
      // Names for the staff table: the user list is small, so fetch it alongside instead of after the grouping.
      prisma.user.findMany({ select: { id: true, name: true } }),
      prisma.task.groupBy({
        by: ["ownerId"],
        where: { deletedAt: null, status: OPEN_TASK, dueAt: { lt: now }, ownerId: { not: null } },
        _count: { _all: true },
      }),
    ]),
    // This month
    Promise.all([
      readKpis(
        user,
        [
          "finance.revenue",
          "finance.revenue_collected",
          "finance.expenses",
          "finance.net_position",
          "finance.outstanding",
          "sales.new_leads",
          "sales.closed_revenue",
          "sales.win_rate",
          "sales.pipeline_value",
          "sales.pipeline_weighted",
          "renewals.value_90",
        ],
        month,
        now,
      ),
      prisma.renewalItem.findMany({
        where: {
          deletedAt: null,
          status: { in: [...LIVE_RENEWAL] },
          renewalDate: { gte: dateOnly(month.fromKey), lt: dateOnly(month.toKey) },
        },
        orderBy: { renewalDate: "asc" },
        take: 30,
      }),
    ]),
    // 16I: what is owed to partners — every ledger line, payouts included, adds up to it.
    prisma.partnerLedgerEntry.aggregate({ _sum: { amount: true } }).then((r) => r._sum.amount ?? dec(0)),
  ]);
  const staffNames = new Map(people.map((u) => [u.id, u.name]));
  const overdueByOwner = new Map(overdueGroups.map((s) => [s.ownerId, s._count._all]));
  lastCeoLoad = { ms: Date.now() - started, at: new Date() };

  return {
    periods: { day, week, month },
    tiles: {
      overdueTasks,
      meetingsToday: meetingsToday.length,
      pendingApprovals: pendingApprovals.length,
      renewals30: Number(renewals30 ?? 0),
    },
    pipeline,
    partnerPayable: payable,
    attention: attention.slice(0, 12),
    lapsed,
    today: {
      overdueTasks: overdueList,
      meetings: meetingsToday,
      // Urgent first, then overdue, then oldest.
      urgentApprovals: [...pendingApprovals]
        .sort(
          (a, b) => approvalUrgency(a, now) - approvalUrgency(b, now) || a.createdAt.getTime() - b.createdAt.getTime(),
        )
        .slice(0, 10),
      invoicesDue: invoicesDueToday,
      renewalsDue: renewalsDueToday,
    },
    week: {
      followUps,
      proposals,
      milestones,
      staff: staffTasks
        .map((s) => ({
          ownerId: s.ownerId!,
          name: staffNames.get(s.ownerId!) ?? "—",
          dueThisWeek: s._count._all,
          overdue: overdueByOwner.get(s.ownerId) ?? 0,
        }))
        .sort((a, b) => b.overdue - a.overdue || b.dueThisWeek - a.dueThisWeek),
    },
    month: { kpis: monthKpis, renewals: renewalsThisMonth },
  };
}

/** MGT-11 — everyone's own Today / This week. */
export async function myDay(actor: Actor, now: Date = new Date()) {
  const user = await requireHuman(actor, { action: "dashboard.my_day", entityType: "Dashboard" });
  const day = periodContaining("day", now);
  const week = periodContaining("week", now);
  const [tasks, attention, approvals, delegated] = await Promise.all([
    prisma.task.findMany({
      where: { deletedAt: null, status: OPEN_TASK, ownerId: user.userId, dueAt: { lt: week.to } },
      orderBy: [{ dueAt: "asc" }, { priority: "asc" }],
      take: 50,
    }),
    attentionFor(user, now, "mine"),
    prisma.approvalRequest.count({ where: { status: "pending", ownerId: user.userId } }),
    prisma.task.count({ where: { deletedAt: null, status: OPEN_TASK, delegatedById: user.userId } }),
  ]);
  const today = tasks.filter((t) => t.dueAt! < day.to);
  const thisWeek = tasks.filter((t) => t.dueAt! >= day.to);
  return {
    periods: { day, week },
    counts: {
      overdue: tasks.filter((t) => t.dueAt! < now).length,
      today: today.length,
      thisWeek: thisWeek.length,
      approvals,
      delegated,
    },
    today,
    thisWeek,
    attention: attention.filter((a) => a.kind !== "task").slice(0, 15),
  };
}

export type CeoDashboard = Awaited<ReturnType<typeof ceoDashboard>>;
export type MyDay = Awaited<ReturnType<typeof myDay>>;
