/**
 * Operation tab (16F): every project alive in the period, in one of four states, with the alerts
 * that state raises. A project is shown if it started before the period ended and had not been closed
 * before it began. Projects open when the deal is won (OPS-01); the guide's "sale done" would come after
 * go-live, because 50/50 terms bill the final invoice there (E-62).
 */
import { prisma } from "@/server/db";
import type { Actor } from "@/server/policies/actor";
import { requireTab } from "@/server/policies/command";
import { rangeFor, type CommandFilters } from "@/server/services/command-centre/filters";
import {
  ALERT_DAYS,
  PROJECT_STATES,
  STATE_HINTS,
  STATE_LABELS,
  percent,
  projectState,
  rupees,
  type ProjectState,
  type ReportTable,
} from "@/lib/command";
import { dec, roundMoney } from "@/lib/money";
import { dateOnly } from "@/lib/periods";
import { TIME_ZONE } from "@/config/brand";
import { addDaysToKey, toDateKey } from "@/lib/workdays";

const OPEN_INVOICE = ["draft", "ready", "approved", "sent", "partly_paid", "overdue"];
const keyOf = (d: Date) => d.toISOString().slice(0, 10);

export async function operation(actor: Actor, f: CommandFilters, now: Date = new Date()) {
  await requireTab(actor, "operation");
  const { range } = await rangeFor(f, now);
  const today = toDateKey(now, TIME_ZONE);

  const projects = await prisma.project.findMany({
    where: {
      deletedAt: null,
      stage: { not: "cancelled" },
      startDate: { lt: dateOnly(range.toKey) },
      OR: [{ closedAt: null }, { closedAt: { gte: range.from } }],
    },
    orderBy: [{ startDate: "desc" }, { number: "desc" }],
    select: {
      id: true,
      number: true,
      name: true,
      stage: true,
      startDate: true,
      targetDate: true,
      clientAcceptedAt: true,
      updatedAt: true,
      createdAt: true,
      dealId: true,
      pm: { select: { name: true } },
      client: { select: { companyId: true, company: { select: { name: true } } } },
      deal: {
        select: {
          finalValue: true,
          fxRate: true,
          lines: {
            select: {
              catalogItemId: true,
              description: true,
              partnerOrders: {
                where: { status: { not: "cancelled" } },
                select: { partner: { select: { name: true } } },
              },
            },
          },
          opportunity: { select: { owner: { select: { name: true } } } },
        },
      },
      milestones: { select: { status: true, updatedAt: true } },
      tickets: {
        where: { status: { in: ["open", "in_progress", "waiting_client"] }, slaDueAt: { lt: now } },
        select: { id: true },
      },
    },
  });
  const dealIds = projects.map((p) => p.dealId).filter((x): x is string => !!x);
  const companyIds = projects
    .filter((p) => projectState(p.stage, !!p.clientAcceptedAt) === "servicing")
    .map((p) => p.client.companyId);
  const [catalogue, openFinals, renewals] = await Promise.all([
    prisma.serviceCatalogItem.findMany({ select: { id: true, name: true } }),
    dealIds.length
      ? prisma.invoice.findMany({
          where: { dealId: { in: dealIds }, kind: "final", status: { in: OPEN_INVOICE as never } },
          select: { dealId: true },
        })
      : [],
    companyIds.length
      ? prisma.renewalItem.findMany({
          where: {
            deletedAt: null,
            clientCompanyId: { in: companyIds },
            status: { notIn: ["cancelled", "draft"] },
            renewalDate: { lte: dateOnly(addDaysToKey(today, ALERT_DAYS.renewalNear)) },
          },
          select: { clientCompanyId: true },
        })
      : [],
  ]);
  const productName = new Map(catalogue.map((c) => [c.id, c.name]));
  const unpaidFinal = new Set(openFinals.map((i) => i.dealId));
  const renewalNear = new Set(renewals.map((r) => r.clientCompanyId));

  const all = projects.flatMap((p) => {
    const state = projectState(p.stage, !!p.clientAcceptedAt);
    if (!state) return [];
    const done = p.milestones.filter((m) => m.status === "done" || m.status === "approved").length;
    const progress =
      state === "completed" || state === "servicing"
        ? 100
        : p.milestones.length
          ? Math.round((done / p.milestones.length) * 100)
          : 0;
    const due = p.targetDate ? keyOf(p.targetDate) : null;
    const lastUpdate = Math.max(p.updatedAt.getTime(), ...p.milestones.map((m) => m.updatedAt.getTime()));
    const alerts: string[] = [];
    if (state === "received" && addDaysToKey(toDateKey(p.createdAt, TIME_ZONE), ALERT_DAYS.notStarted) < today)
      alerts.push(`Not started in ${ALERT_DAYS.notStarted} days`);
    if (state === "ongoing" && due && due < today) alerts.push("Due date passed");
    if (state === "ongoing" && addDaysToKey(toDateKey(new Date(lastUpdate), TIME_ZONE), ALERT_DAYS.noUpdate) < today)
      alerts.push(`No update in ${ALERT_DAYS.noUpdate} days`);
    if (state === "completed" && p.dealId && unpaidFinal.has(p.dealId)) alerts.push("Final invoice unpaid");
    if (state === "servicing" && p.tickets.length) alerts.push("Ticket overdue");
    if (state === "servicing" && renewalNear.has(p.client.companyId)) alerts.push("Renewal near");
    const products = [
      ...new Set(
        (p.deal?.lines ?? []).map((l) => (l.catalogItemId && productName.get(l.catalogItemId)) || l.description),
      ),
    ];
    return [
      {
        id: p.id,
        number: p.number,
        name: p.name,
        client: p.client.company.name,
        product: products.join(", ") || "—",
        partner:
          [...new Set((p.deal?.lines ?? []).flatMap((l) => l.partnerOrders.map((o) => o.partner.name)))].join(", ") ||
          "In-house",
        rep: p.deal?.opportunity.owner.name ?? "—",
        pm: p.pm.name,
        start: keyOf(p.startDate),
        due,
        progress,
        state,
        value: p.deal ? roundMoney(p.deal.finalValue.times(p.deal.fxRate)) : null,
        alerts,
      },
    ];
  });
  const selected = PROJECT_STATES.find((s) => s === f.state) ?? null;
  return {
    range,
    selected,
    cards: PROJECT_STATES.map((s) => ({
      state: s,
      label: STATE_LABELS[s],
      hint: STATE_HINTS[s],
      count: all.filter((p) => p.state === s).length,
      alerts: all.filter((p) => p.state === s && p.alerts.length).length,
    })),
    projects: selected ? all.filter((p) => p.state === selected) : all,
  };
}

export type Operation = Awaited<ReturnType<typeof operation>>;

const SHORT: Record<ProjectState, string> = {
  received: "Received",
  ongoing: "Ongoing",
  completed: "Completed",
  servicing: "Servicing",
};

export function operationTables(o: Operation): ReportTable[] {
  const value = o.projects.reduce((t, p) => t.plus(p.value ?? 0), dec(0));
  return [
    {
      key: "projects",
      title: o.selected ? STATE_LABELS[o.selected] : "All projects",
      columns: [
        { label: "ID" },
        { label: "Project" },
        { label: "Client" },
        { label: "Product" },
        { label: "Partner" },
        { label: "Sales rep" },
        { label: "PM" },
        { label: "Start" },
        { label: "Due" },
        { label: "Progress", align: "right" },
        { label: "Status" },
        { label: "Value (LKR)", align: "right" },
        { label: "Alerts" },
      ],
      rows: o.projects.map((p) => [
        p.number,
        p.name,
        p.client,
        p.product,
        p.partner,
        p.rep,
        p.pm,
        p.start,
        p.due ?? "—",
        percent(p.progress, 100, 0),
        SHORT[p.state],
        p.value ? rupees(p.value) : "—",
        p.alerts.join("; ") || "—",
      ]),
      total: [
        `${o.projects.length} project${o.projects.length === 1 ? "" : "s"}`,
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        rupees(value),
        "",
      ],
    },
  ];
}
