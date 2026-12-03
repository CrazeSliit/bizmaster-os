/**
 * Today for Admin/Ops (16A, 16I, E-69). The Owner's Today is the CEO dashboard and stays Owner-only (MGT-S8);
 * this is the operational part of it: the same figures without revenue, which limited Finance may not see
 * (DSH-S2), and the admin's own "needs attention" list — the company-wide one names private tasks and salary
 * approvals.
 */
import { prisma } from "@/server/db";
import type { Actor } from "@/server/policies/actor";
import { canOpenTab, requireTab } from "@/server/policies/command";
import { hasArea } from "@/server/policies/access";
import { kpiValue } from "@/server/kpi/cached";
import { myDay } from "@/server/services/command";
import { partnerPayable } from "@/server/services/command-centre/partners";
import { rupees, type ReportTable } from "@/lib/command";
import { dec } from "@/lib/money";
import { periodContaining } from "@/lib/periods";
import { formatDate } from "@/lib/dates";

export async function today(actor: Actor, now: Date = new Date()) {
  const { user } = await requireTab(actor, "today");
  const day = periodContaining("day", now);
  const month = periodContaining("month", now);
  const seesPartners = await canOpenTab(user, "partners");
  const [overdueTasks, meetings, renewals30, pipeline, payable, mine] = await Promise.all([
    prisma.task.count({
      where: { deletedAt: null, isPrivate: false, status: { in: ["open", "in_progress"] }, dueAt: { lt: now } },
    }),
    prisma.activity.count({ where: { type: { in: ["meeting", "visit"] }, occurredAt: { gte: day.from, lt: day.to } } }),
    hasArea(user, "renewals", "limited") ? kpiValue("renewals.due_30", day, now) : null,
    kpiValue("sales.pipeline_value", month, now),
    seesPartners ? partnerPayable() : null,
    myDay(actor, now),
  ]);
  return {
    overdueTasks,
    meetings,
    renewals30: renewals30 === null ? null : Number(renewals30 ?? 0),
    pipeline: pipeline ?? dec(0),
    partnerPayable: payable,
    approvals: mine.counts.approvals,
    attention: mine.attention.slice(0, 12),
  };
}

export type Today = Awaited<ReturnType<typeof today>>;

export function todayTables(t: Today): ReportTable[] {
  return [
    {
      key: "figures",
      title: "Today",
      columns: [{ label: "Figure" }, { label: "Value", align: "right" }],
      rows: [
        ["Overdue tasks (team)", String(t.overdueTasks)],
        ["Meetings today", String(t.meetings)],
        ["Approvals for me", String(t.approvals)],
        ...(t.renewals30 === null ? [] : [["Renewals in 30 days", String(t.renewals30)]]),
        ["Open pipeline (LKR)", rupees(t.pipeline)],
        ...(t.partnerPayable === null ? [] : [["Partner payable (LKR)", rupees(t.partnerPayable)]]),
      ],
    },
    {
      key: "attention",
      title: "Needs your attention",
      columns: [{ label: "What" }, { label: "Due" }],
      rows: t.attention.map((a) => [a.title, formatDate(a.dueAt)]),
    },
  ];
}
