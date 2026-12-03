/**
 * Partners tab (16G, E-69): one row and one card per partner. Sales are the year to date; earned, paid and
 * payable are the whole ledger, so payable = earned − paid always holds. Owner, Admin/Ops and Finance.
 * Provisioning errors and the partner portal of the guide need partner API connections, which don't exist here.
 */
import { prisma, type Tx } from "@/server/db";
import type { Actor } from "@/server/policies/actor";
import { hasArea } from "@/server/policies/access";
import { requireTab } from "@/server/policies/command";
import { rangeFor, type CommandFilters } from "@/server/services/command-centre/filters";
import { closedSales } from "@/server/services/command-centre/sales";
import { ORDER_STATUS_LABELS, PAYOUT_STATUS_LABELS, TERM_LABELS } from "@/server/services/partners";
import { rupees, type ReportTable } from "@/lib/command";
import { dec, type Decimal } from "@/lib/money";
import { TIME_ZONE } from "@/config/brand";
import { toDateKey } from "@/lib/workdays";

const API_LABELS = { none: "No API", sandbox: "Sandbox", live: "API live" } as const;

export interface Balance {
  earned: Decimal;
  paid: Decimal;
  payable: Decimal;
  held: Decimal;
}

/** Ledger balances per partner; with `before`, as they stood before that month began (YYYY-MM). */
export async function partnerBalances(db: typeof prisma | Tx, before?: string): Promise<Map<string, Balance>> {
  const rows = await db.partnerLedgerEntry.findMany({
    where: before ? { month: { lt: before } } : {},
    select: { partnerId: true, type: true, amount: true, heldAt: true },
  });
  const out = new Map<string, Balance>();
  for (const r of rows) {
    const b = out.get(r.partnerId) ?? { earned: dec(0), paid: dec(0), payable: dec(0), held: dec(0) };
    if (r.type === "payout") b.paid = b.paid.minus(r.amount);
    else b.earned = b.earned.plus(r.amount);
    if (r.heldAt) b.held = b.held.plus(r.amount);
    b.payable = b.earned.minus(b.paid);
    out.set(r.partnerId, b);
  }
  return out;
}

/** Total owed to partners — the "partner payable" figure of the Today view. */
export async function partnerPayable(): Promise<Decimal> {
  return [...(await partnerBalances(prisma)).values()].reduce((t, b) => t.plus(b.payable), dec(0));
}

const days = (from: Date, to: Date) => Math.max(0, Math.round((to.getTime() - from.getTime()) / 86400_000));

export async function partners(actor: Actor, f: CommandFilters, now: Date = new Date()) {
  const { user } = await requireTab(actor, "partners");
  const { range } = await rangeFor(f, now);
  const [rows, balances, sales, items, openLines] = await Promise.all([
    prisma.partner.findMany({
      orderBy: [{ active: "desc" }, { name: "asc" }],
      include: {
        terms: { orderBy: [{ effectiveFrom: "desc" }, { createdAt: "desc" }] },
        orders: {
          orderBy: { createdAt: "desc" },
          include: {
            dealLine: { select: { description: true } },
            deal: { select: { number: true, opportunity: { select: { company: { select: { name: true } } } } } },
          },
        },
        payouts: { orderBy: { createdAt: "desc" }, take: 12 },
        ledger: { orderBy: { createdAt: "desc" }, take: 40 },
      },
    }),
    partnerBalances(prisma),
    closedSales(range, {}),
    prisma.serviceCatalogItem.findMany({
      orderBy: { sortOrder: "asc" },
      select: { id: true, name: true, active: true },
    }),
    user.isAdmin
      ? prisma.dealLine.findMany({
          where: {
            deal: { wonAt: { not: null }, cancelledAt: null },
            partnerOrders: { none: { status: { not: "cancelled" } } },
          },
          orderBy: { deal: { wonAt: "desc" } },
          take: 100,
          select: {
            id: true,
            description: true,
            deal: { select: { number: true, opportunity: { select: { company: { select: { name: true } } } } } },
          },
        })
      : [],
  ]);
  const itemName = new Map(items.map((i) => [i.id, i.name]));
  const salesBy = new Map<string, Decimal>();
  for (const s of sales)
    for (const p of s.parts)
      if (p.partnerId) salesBy.set(p.partnerId, (salesBy.get(p.partnerId) ?? dec(0)).plus(p.value));
  const zero: Balance = { earned: dec(0), paid: dec(0), payable: dec(0), held: dec(0) };
  const termText = (t: {
    kind: keyof typeof TERM_LABELS;
    pct: Decimal | null;
    fixedAmount: Decimal | null;
    baseCost: Decimal | null;
    directCost: Decimal | null;
  }) =>
    t.kind === "fixed"
      ? `LKR ${rupees(t.fixedAmount ?? dec(0))} per order`
      : t.kind === "percent_of_sale"
        ? `${t.pct?.toString()}% of sale`
        : `Base LKR ${rupees(t.baseCost ?? dec(0))} + ${t.pct?.toString()}% of profit${t.directCost?.gt(0) ? ` after LKR ${rupees(t.directCost)} direct costs` : ""}`;

  const list = rows.map((p) => {
    const live = p.orders.filter((o) => o.status !== "cancelled");
    const delivered = live.filter((o) => o.deliveredAt);
    const average = delivered.length
      ? Math.round((delivered.reduce((t, o) => t + days(o.sentAt, o.deliveredAt!), 0) / delivered.length) * 10) / 10
      : null;
    const open =
      p.payouts.find(
        (x) => x.status === "pending_finance" || x.status === "pending_owner" || x.status === "approved",
      ) ?? null;
    return {
      id: p.id,
      version: p.version,
      name: p.name,
      services: p.services,
      apiStatus: p.apiStatus,
      api: API_LABELS[p.apiStatus],
      slaDays: p.slaDays,
      active: p.active,
      counts: {
        orders: live.length,
        to_deliver: live.filter((o) => o.status === "to_deliver").length,
        in_progress: live.filter((o) => o.status === "in_progress").length,
        active: live.filter((o) => o.status === "active").length,
      },
      average,
      late: average !== null && p.slaDays !== null && average > p.slaDays,
      sales: salesBy.get(p.id) ?? dec(0),
      ...(balances.get(p.id) ?? zero),
      terms: p.terms.map((t) => ({
        id: t.id,
        service: t.catalogItemId ? (itemName.get(t.catalogItemId) ?? "Service") : "All other services",
        text: termText(t),
        from: t.effectiveFrom.toISOString().slice(0, 10),
      })),
      orders: live.map((o) => ({
        id: o.id,
        version: o.version,
        label: `${o.deal.number} · ${o.deal.opportunity.company.name}`,
        work: o.dealLine.description,
        status: o.status,
        statusLabel: ORDER_STATUS_LABELS[o.status],
        terms: termText(o),
        due: o.dueOn ? o.dueOn.toISOString().slice(0, 10) : null,
      })),
      ledger: p.ledger.map((l) => ({
        id: l.id,
        on: toDateKey(l.createdAt, TIME_ZONE),
        type: l.type,
        amount: l.amount,
        reason: l.reason,
        held: !!l.heldAt,
        free: !l.payoutId && l.type !== "payout",
      })),
      openPayout: open
        ? {
            id: open.id,
            version: open.version,
            amount: open.amount,
            status: open.status,
            statusLabel: PAYOUT_STATUS_LABELS[open.status],
            canApprove:
              open.createdById !== user.userId &&
              (open.status === "pending_finance" || (open.status === "pending_owner" && user.isOwner)),
            canReject:
              open.status !== "approved" &&
              (open.createdById === user.userId || open.status === "pending_finance" || user.isOwner),
            canPay: open.status === "approved",
          }
        : null,
      payouts: p.payouts.map((x) => ({
        id: x.id,
        on: toDateKey(x.createdAt, TIME_ZONE),
        amount: x.amount,
        statusLabel: PAYOUT_STATUS_LABELS[x.status],
        paidOn: x.paidOn ? x.paidOn.toISOString().slice(0, 10) : null,
        note: x.rejectReason ?? x.reference ?? "",
      })),
    };
  });
  return {
    range,
    partners: list,
    can: { terms: user.isOwner, orders: user.isAdmin, money: hasArea(user, "finance", "full") },
    services: items.filter((i) => i.active).map((i) => ({ id: i.id, name: i.name })),
    openLines: openLines.map((l) => ({
      id: l.id,
      label: `${l.deal.number} · ${l.deal.opportunity.company.name}: ${l.description}`,
    })),
  };
}

export type Partners = Awaited<ReturnType<typeof partners>>;

const num = (label: string) => ({ label, align: "right" as const });

export function partnersTables(p: Partners): ReportTable[] {
  const sum = (pick: (x: Partners["partners"][number]) => Decimal) =>
    rupees(p.partners.reduce((t, x) => t.plus(pick(x)), dec(0)));
  const count = (pick: (x: Partners["partners"][number]) => number) =>
    String(p.partners.reduce((t, x) => t + pick(x), 0));
  return [
    {
      key: "partners",
      title: "Partners (LKR)",
      note: `Sales: deals fully paid in ${p.range.label}, the partner's lines only, before tax. Earned, paid and payable: the whole ledger. Commission is earned as the client's cash arrives.`,
      columns: [
        { label: "Partner" },
        { label: "Services" },
        { label: "API" },
        num("Orders"),
        num("Active"),
        num("Sales"),
        num("Earned"),
        num("Paid"),
        num("Payable"),
      ],
      rows: p.partners.map((x) => [
        x.active ? x.name : `${x.name} (closed)`,
        x.services,
        x.api,
        String(x.counts.orders),
        String(x.counts.active),
        rupees(x.sales),
        rupees(x.earned),
        rupees(x.paid),
        rupees(x.payable),
      ]),
      total: [
        "Total",
        "",
        "",
        count((x) => x.counts.orders),
        count((x) => x.counts.active),
        sum((x) => x.sales),
        sum((x) => x.earned),
        sum((x) => x.paid),
        sum((x) => x.payable),
      ],
    },
    {
      key: "delivery",
      title: "Orders and delivery",
      columns: [
        { label: "Partner" },
        num("To deliver"),
        num("In progress"),
        num("Active"),
        num("Average days"),
        num("SLA days"),
        num("Held (LKR)"),
        { label: "Payout" },
      ],
      rows: p.partners.map((x) => [
        x.name,
        String(x.counts.to_deliver),
        String(x.counts.in_progress),
        String(x.counts.active),
        x.average === null ? "—" : String(x.average),
        x.slaDays === null ? "—" : String(x.slaDays),
        rupees(x.held),
        x.openPayout ? `${x.openPayout.statusLabel}: ${rupees(x.openPayout.amount)}` : "—",
      ]),
    },
    ...p.partners
      .filter((x) => x.ledger.length)
      .map((x) => ({
        key: `ledger_${x.id}`,
        title: `${x.name}: statement`,
        note: "The latest 40 lines. Lines are never edited; a correction is a new line.",
        columns: [{ label: "Date" }, { label: "Line" }, { label: "Reason" }, num("Amount (LKR)"), { label: "Held" }],
        rows: x.ledger.map((l) => [
          l.on,
          l.type.replace(/^./, (c) => c.toUpperCase()),
          l.reason,
          rupees(l.amount),
          l.held ? "Held" : "",
        ]),
      })),
  ];
}
