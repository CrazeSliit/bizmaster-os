/**
 * Business / Sales → Sales (16D, 16E): sales value by month, cumulative, and by product.
 *
 * A sale is a won deal whose instalments are all fully paid; it counts once, in the month the last
 * payment (or credit) came in. Value = the deal's invoices net of discount and before tax, in LKR at
 * the invoice rate, less approved credit notes — the P&L convention (E-41). Advance-only payments are
 * not sales yet. Recurring service invoices and invoices without a deal are not deals, so they stay
 * in Finance (E-63). Each deal's value is split over its deal lines, so products always add up to it.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/server/db";
import type { Actor } from "@/server/policies/actor";
import { requireTab } from "@/server/policies/command";
import {
  rangeFor,
  salesFilterOptions,
  salesPeople,
  type CommandFilters,
} from "@/server/services/command-centre/filters";
import {
  addMonths,
  financialYearStart,
  isSaleDone,
  monthLabel,
  monthsIn,
  percent,
  rupees,
  type DashboardRange,
  type ReportTable,
} from "@/lib/command";
import { dec, roundMoney, type Decimal } from "@/lib/money";
import { dateOnly } from "@/lib/periods";
import { TIME_ZONE } from "@/config/brand";
import { atLocalTime, toDateKey } from "@/lib/workdays";

export const OTHER_PRODUCT = "other";
/** Products with a chart colour of their own; the rest share the eighth. */
const COLOURED_PRODUCTS = 7;

export interface ClosedSale {
  dealId: string;
  /** The salesperson: the opportunity's owner. */
  ownerId: string;
  /** YYYY-MM-DD the sale was settled. */
  doneOn: string;
  value: Decimal;
  /** The same value line by line: what was sold, and which partner delivers it. */
  parts: { productId: string; partnerId: string | null; value: Decimal }[];
  products: { id: string; value: Decimal }[];
}

/** Split `value` over the lines in proportion; the last line takes the rounding, so the parts add up exactly. */
export function splitByLines(
  value: Decimal,
  lines: { productId: string; amount: Decimal }[],
): { id: string; value: Decimal }[] {
  const base = lines.reduce((t, l) => t.plus(l.amount), dec(0));
  if (base.lte(0)) return [{ id: OTHER_PRODUCT, value }];
  let left = value;
  const parts = new Map<string, Decimal>();
  lines.forEach((l, i) => {
    const part = i === lines.length - 1 ? left : roundMoney(value.times(l.amount).dividedBy(base));
    left = left.minus(part);
    parts.set(l.productId, (parts.get(l.productId) ?? dec(0)).plus(part));
  });
  return [...parts].map(([id, v]) => ({ id, value: v }));
}

/** The day the last payment or credit came in (YYYY-MM-DD), for a deal whose instalments are all paid. */
export function settledOn(
  invoices: { allocations: { payment: { receivedOn: Date } }[]; creditNotes: { approvedAt: Date | null }[] }[],
): string | undefined {
  const days = invoices.flatMap((i) => [
    ...i.allocations.map((a) => a.payment.receivedOn.toISOString().slice(0, 10)),
    ...i.creditNotes.flatMap((c) => (c.approvedAt ? [toDateKey(c.approvedAt, TIME_ZONE)] : [])),
  ]);
  return days.sort().at(-1);
}

export async function closedSales(
  r: Pick<DashboardRange, "fromKey" | "toKey">,
  people: Prisma.UserWhereInput,
): Promise<ClosedSale[]> {
  const dates = { gte: dateOnly(r.fromKey), lt: dateOnly(r.toKey) };
  const instants = { gte: atLocalTime(r.fromKey, "00:00", TIME_ZONE), lt: atLocalTime(r.toKey, "00:00", TIME_ZONE) };
  // Any deal touched by money in the range may have been settled in it; the exact date is checked below.
  const touched = await prisma.invoice.findMany({
    where: {
      dealId: { not: null },
      kind: { not: "recurring" },
      status: "paid",
      OR: [
        { allocations: { some: { payment: { receivedOn: dates, status: { not: "bounced" } } } } },
        { creditNotes: { some: { status: "approved", approvedAt: instants } } },
      ],
    },
    select: { dealId: true },
    distinct: ["dealId"],
  });
  const ids = touched.map((t) => t.dealId!);
  if (!ids.length) return [];
  const [deals, invoices] = await Promise.all([
    prisma.deal.findMany({
      where: { id: { in: ids }, cancelledAt: null, opportunity: { owner: people } },
      select: {
        id: true,
        opportunity: { select: { ownerId: true } },
        lines: {
          select: {
            id: true,
            catalogItemId: true,
            lineTotal: true,
            partnerOrders: { where: { status: { not: "cancelled" } }, select: { partnerId: true }, take: 1 },
          },
        },
      },
    }),
    prisma.invoice.findMany({
      where: { dealId: { in: ids }, kind: { not: "recurring" }, status: { not: "void" } },
      select: {
        dealId: true,
        kind: true,
        status: true,
        subtotal: true,
        discountTotal: true,
        fxRate: true,
        allocations: {
          where: { payment: { status: { not: "bounced" } } },
          select: { payment: { select: { receivedOn: true } } },
        },
        creditNotes: { where: { status: "approved" }, select: { amount: true, approvedAt: true } },
      },
    }),
  ]);
  const byDeal = Map.groupBy(invoices, (i) => i.dealId!);
  const out: ClosedSale[] = [];
  for (const d of deals) {
    const inv = byDeal.get(d.id) ?? [];
    if (!isSaleDone(inv.map((i) => ({ kind: i.kind, status: i.status, issued: true })))) continue;
    const doneOn = settledOn(inv);
    if (!doneOn || doneOn < r.fromKey || doneOn >= r.toKey) continue;
    const value = inv.reduce(
      (t, i) =>
        t.plus(
          roundMoney(
            i.subtotal
              .minus(i.discountTotal)
              .minus(i.creditNotes.reduce((c, n) => c.plus(n.amount), dec(0)))
              .times(i.fxRate),
          ),
        ),
      dec(0),
    );
    const line = new Map(d.lines.map((l) => [l.id, l]));
    const parts = splitByLines(
      value,
      d.lines.map((l) => ({ productId: l.id, amount: l.lineTotal })),
    ).map((x) => ({
      productId: line.get(x.id)?.catalogItemId ?? OTHER_PRODUCT,
      partnerId: line.get(x.id)?.partnerOrders[0]?.partnerId ?? null,
      value: x.value,
    }));
    out.push({ dealId: d.id, ownerId: d.opportunity.ownerId, doneOn, value, parts, products: byProduct(parts) });
  }
  return out;
}

function byProduct(parts: ClosedSale["parts"]): ClosedSale["products"] {
  const sums = new Map<string, Decimal>();
  for (const p of parts) sums.set(p.productId, (sums.get(p.productId) ?? dec(0)).plus(p.value));
  return [...sums].map(([id, value]) => ({ id, value }));
}

/** With a product or partner filter, a sale is worth only that share, and sales without it drop out. */
function only(sales: ClosedSale[], f: Pick<CommandFilters, "productId" | "partnerId">): ClosedSale[] {
  if (!f.productId && !f.partnerId) return sales;
  return sales.flatMap((s) => {
    const parts = s.parts.filter(
      (p) => (!f.productId || p.productId === f.productId) && (!f.partnerId || p.partnerId === f.partnerId),
    );
    return parts.length
      ? [{ ...s, parts, value: parts.reduce((t, p) => t.plus(p.value), dec(0)), products: byProduct(parts) }]
      : [];
  });
}

export async function sales(actor: Actor, f: CommandFilters, now: Date = new Date()) {
  const scope = await requireTab(actor, "business");
  const [{ range, startMonth }, people] = await Promise.all([rangeFor(f, now), salesPeople(scope, f)]);
  const wholeMonths = range.fromKey.endsWith("-01") && range.toKey.endsWith("-01");
  const lastYear = {
    fromKey: `${addMonths(range.fromKey.slice(0, 7), -12)}-01`,
    toKey: `${addMonths(range.toKey.slice(0, 7), -12)}-01`,
  };
  const [current, previous, catalogue, options] = await Promise.all([
    closedSales(range, people),
    // Part-months aren't comparable, so last year is only read for whole-month periods.
    wholeMonths ? closedSales(lastYear, people) : Promise.resolve([]),
    prisma.serviceCatalogItem.findMany({ orderBy: { sortOrder: "asc" }, select: { id: true, name: true } }),
    salesFilterOptions(scope),
  ]);
  const mine = only(current, f);
  const before = only(previous, f);
  const byMonth = Map.groupBy(mine, (s) => s.doneOn.slice(0, 7));
  const beforeByMonth = Map.groupBy(before, (s) => s.doneOn.slice(0, 7));
  const total = (list: ClosedSale[] | undefined) => (list ?? []).reduce((t, s) => t.plus(s.value), dec(0));

  // Products with a sale in the period, in catalogue order; "Other" last.
  const sold = new Set(mine.flatMap((s) => s.products.map((p) => p.id)));
  const known = new Set(catalogue.map((c) => c.id));
  // The chart colour follows the product's place in the whole catalogue, so a filter never repaints it.
  const ranked = catalogue.map((c, i) => ({ ...c, slot: i < COLOURED_PRODUCTS ? i + 1 : null }));
  const products: { id: string; name: string; slot: number | null }[] = [
    ...ranked.filter((c) => sold.has(c.id)),
    ...([...sold].some((id) => !known.has(id)) ? [{ id: OTHER_PRODUCT, name: "Other", slot: null }] : []),
  ];
  const productOf = (id: string) => (known.has(id) ? id : OTHER_PRODUCT);

  let running = dec(0);
  const runningBy = new Map<string, Decimal>();
  const months = monthsIn(range).map((key, i) => {
    // 16D: the running total starts again at the start of each financial year.
    if (i > 0 && financialYearStart(key, startMonth) === key) {
      running = dec(0);
      runningBy.clear();
    }
    const list = byMonth.get(key) ?? [];
    const value = total(list);
    running = running.plus(value);
    const monthly = new Map<string, Decimal>();
    for (const s of list)
      for (const p of s.products) monthly.set(productOf(p.id), (monthly.get(productOf(p.id)) ?? dec(0)).plus(p.value));
    for (const p of products) runningBy.set(p.id, (runningBy.get(p.id) ?? dec(0)).plus(monthly.get(p.id) ?? dec(0)));
    return {
      key,
      label: monthLabel(key),
      value,
      cumulative: running,
      deals: list.length,
      lastYear: wholeMonths ? total(beforeByMonth.get(addMonths(key, -12))) : null,
      products: Object.fromEntries(products.map((p) => [p.id, monthly.get(p.id) ?? dec(0)])) as Record<string, Decimal>,
      productsCumulative: Object.fromEntries(products.map((p) => [p.id, runningBy.get(p.id)!])) as Record<
        string,
        Decimal
      >,
    };
  });

  const grand = total(mine);
  return {
    range,
    options,
    months,
    products: products.map((p) => ({ ...p, value: months.reduce((t, m) => t.plus(m.products[p.id]), dec(0)) })),
    total: grand,
    deals: mine.length,
    monthlyAverage: months.length ? roundMoney(grand.dividedBy(months.length)) : dec(0),
    averageDeal: mine.length ? roundMoney(grand.dividedBy(mine.length)) : null,
  };
}

export type Sales = Awaited<ReturnType<typeof sales>>;

/** "+7.9%" against the month before; a dash when there is nothing to compare with. */
export function change(value: Decimal, before: Decimal | null | undefined): string {
  if (!before || before.isZero()) return "—";
  const pct = value.minus(before).times(100).dividedBy(before).toDecimalPlaces(1);
  return `${pct.gt(0) ? "+" : ""}${pct.toFixed(1)}%`;
}

const num = (label: string) => ({ label, align: "right" as const });
const avg = (value: Decimal, deals: number) => (deals ? rupees(value.dividedBy(deals)) : "—");

export function salesTables(s: Sales): ReportTable[] {
  const last = s.months.at(-1);
  const names = s.products.map((p) => num(p.name));
  const productRows = (pick: "products" | "productsCumulative", total: "value" | "cumulative") =>
    s.months.map((m) => [m.label, ...s.products.map((p) => rupees(m[pick][p.id])), rupees(m[total])]);
  return [
    {
      key: "monthly",
      title: "Monthly and cumulative sales (LKR)",
      note: "Deals fully paid in the month, before tax. Advance-only payments are in Finance, not here.",
      columns: [
        { label: "Month" },
        num("Monthly sales"),
        num("Cumulative sales"),
        num("Month-on-month"),
        num("Same month last year"),
        num("Deals"),
        num("Avg deal"),
      ],
      rows: s.months.map((m, i) => [
        m.label,
        rupees(m.value),
        rupees(m.cumulative),
        change(m.value, s.months[i - 1]?.value),
        m.lastYear === null ? "—" : rupees(m.lastYear),
        String(m.deals),
        avg(m.value, m.deals),
      ]),
      total: [
        "Total",
        rupees(s.total),
        last ? rupees(last.cumulative) : "0",
        "",
        "",
        String(s.deals),
        avg(s.total, s.deals),
      ],
    },
    {
      key: "products",
      title: "Product summary (LKR)",
      columns: [{ label: "Product" }, num("Sales"), num("Share")],
      rows: s.products.map((p) => [
        p.name,
        rupees(p.value),
        s.total.isZero() ? "—" : `${p.value.times(100).dividedBy(s.total).toFixed(1)}%`,
      ]),
      total: ["Total", rupees(s.total), percent(s.total.isZero() ? 0 : 1, s.total.isZero() ? 0 : 1)],
    },
    {
      key: "products_monthly",
      title: "Product sales by month (LKR)",
      columns: [{ label: "Month" }, ...names, num("Total")],
      rows: productRows("products", "value"),
      total: ["Total", ...s.products.map((p) => rupees(p.value)), rupees(s.total)],
    },
    {
      key: "products_cumulative",
      title: "Product sales, cumulative (LKR)",
      columns: [{ label: "Month" }, ...names, num("Total")],
      rows: productRows("productsCumulative", "cumulative"),
    },
  ];
}
