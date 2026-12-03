/**
 * Clients tab (16A, 16I): every client with stage, owner, services, balance and next payment, as they
 * stand now, so the period filter doesn't apply. The stage is the ten-stage position of the client's
 * newest live opportunity (the Pipeline tab's own rule); the balance is what issued invoices still owe, in LKR.
 */
import { prisma } from "@/server/db";
import type { Actor } from "@/server/policies/actor";
import { requireTab } from "@/server/policies/command";
import { stagedOpportunities } from "@/server/services/command-centre/pipeline";
import { LIVE } from "@/server/services/renewals";
import { TEN_STAGE_LABELS, rupees, type ReportTable } from "@/lib/command";
import { dec, roundMoney } from "@/lib/money";
import { TIME_ZONE } from "@/config/brand";
import { toDateKey } from "@/lib/workdays";

const OWED = ["approved", "sent", "partly_paid", "overdue"] as const;
const STATUS: Record<string, string> = {
  onboarding: "Onboarding",
  active: "Active",
  at_risk: "At risk",
  churned: "Churned",
};
const keyOf = (d: Date) => d.toISOString().slice(0, 10);

export async function clients(actor: Actor, now: Date = new Date()) {
  await requireTab(actor, "clients");
  const list = await prisma.client.findMany({
    orderBy: { company: { name: "asc" } },
    select: {
      id: true,
      status: true,
      companyId: true,
      company: { select: { name: true } },
      accountManager: { select: { name: true } },
    },
  });
  const companyIds = list.map((c) => c.companyId);
  const [staged, lines, catalogue, renewals, invoices] = await Promise.all([
    stagedOpportunities({ companyId: { in: companyIds } }, now),
    prisma.dealLine.findMany({
      where: { deal: { cancelledAt: null, opportunity: { companyId: { in: companyIds }, deletedAt: null } } },
      select: {
        catalogItemId: true,
        description: true,
        deal: { select: { opportunity: { select: { companyId: true } } } },
      },
    }),
    prisma.serviceCatalogItem.findMany({ select: { id: true, name: true } }),
    prisma.renewalItem.findMany({
      where: { deletedAt: null, clientCompanyId: { in: companyIds }, status: { in: LIVE } },
      select: { clientCompanyId: true, name: true },
    }),
    prisma.invoice.findMany({
      where: { companyId: { in: companyIds }, status: { in: [...OWED] } },
      orderBy: { dueDate: "asc" },
      select: {
        companyId: true,
        number: true,
        dueDate: true,
        total: true,
        amountPaid: true,
        creditApplied: true,
        fxRate: true,
      },
    }),
  ]);
  const productName = new Map(catalogue.map((c) => [c.id, c.name]));
  const servicesOf = new Map<string, Set<string>>();
  const addService = (companyId: string, name: string) =>
    servicesOf.set(companyId, (servicesOf.get(companyId) ?? new Set()).add(name));
  for (const l of lines)
    addService(l.deal.opportunity.companyId, (l.catalogItemId && productName.get(l.catalogItemId)) || l.description);
  for (const r of renewals) addService(r.clientCompanyId!, r.name);
  // Newest first, so the first one found for a company is its current work.
  const stageOf = new Map<string, string>();
  for (const o of staged) if (!stageOf.has(o.companyId)) stageOf.set(o.companyId, TEN_STAGE_LABELS[o.stage]);
  const owedBy = Map.groupBy(
    invoices
      .map((i) => ({ ...i, owed: roundMoney(i.total.minus(i.amountPaid).minus(i.creditApplied).times(i.fxRate)) }))
      .filter((i) => i.owed.gt(0)),
    (i) => i.companyId,
  );
  const today = toDateKey(now, TIME_ZONE);

  const rows = list.map((c) => {
    const owed = owedBy.get(c.companyId) ?? [];
    const next = owed[0];
    return {
      id: c.id,
      name: c.company.name,
      stage: stageOf.get(c.companyId) ?? null,
      owner: c.accountManager.name,
      services: [...(servicesOf.get(c.companyId) ?? [])],
      balance: owed.reduce((t, i) => t.plus(i.owed), dec(0)),
      next: next ? { on: keyOf(next.dueDate), amount: next.owed, late: keyOf(next.dueDate) < today } : null,
      status: c.status,
    };
  });
  return {
    rows,
    total: rows.reduce((t, r) => t.plus(r.balance), dec(0)),
    late: rows.filter((r) => r.next?.late).length,
    atRisk: rows.filter((r) => r.status === "at_risk").length,
  };
}

export type Clients = Awaited<ReturnType<typeof clients>>;

export function clientsTables(c: Clients): ReportTable[] {
  return [
    {
      key: "clients",
      title: "Clients",
      note: "Balance is what issued invoices still owe, in LKR. Next payment is the earliest of them.",
      columns: [
        { label: "Client" },
        { label: "Stage" },
        { label: "Owner" },
        { label: "Services" },
        { label: "Balance (LKR)", align: "right" },
        { label: "Next payment" },
        { label: "Status" },
      ],
      rows: c.rows.map((r) => [
        r.name,
        r.stage ?? "—",
        r.owner,
        r.services.join(", ") || "—",
        rupees(r.balance),
        r.next ? `${r.next.on} · ${rupees(r.next.amount)}${r.next.late ? " (late)" : ""}` : "—",
        STATUS[r.status] ?? r.status,
      ]),
      total: [`${c.rows.length} client${c.rows.length === 1 ? "" : "s"}`, "", "", "", rupees(c.total), "", ""],
    },
  ];
}
