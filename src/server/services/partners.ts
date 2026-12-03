/**
 * Partners (v1.1 guide 16G and page 21, E-69): who delivers a sold line, on which terms, what they have
 * earned, and paying them.
 *
 *  • terms are entered by the Owner per partner and service, with a start date; nothing is preset. An order
 *    keeps the terms that were in force when the deal was won
 *  • commission is earned only as cash arrives: what is earned follows the paid share of the deal's invoices,
 *    down as well as up (a bounced cheque or a cancelled deal adds a reversal)
 *  • the ledger is append-only. Balances are sums: payable = earned − paid. A disputed line is held, not edited
 *  • a payout needs two people, and the CEO too above the approval limit (Settings); only a person can approve
 *    or record one, with a step-up (P-4). Recording it moves no money
 */
import { z } from "zod";
import { Prisma, type PartnerOrder } from "@prisma/client";
import { prisma, type Tx } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { emitEvent } from "@/server/events/outbox";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { hasArea, requireOwner, requireStepUp } from "@/server/policies/access";
import type { Actor, UserActor } from "@/server/policies/actor";
import { requireTab } from "@/server/policies/command";
import { loadCalendar } from "@/server/services/calendar";
import { splitByLines } from "@/server/services/command-centre/sales";
import { assertPeriodOpen } from "@/server/services/finance/period";
import { getSetting } from "@/server/services/settings";
import { closeTasksFor, createSystemTask } from "@/server/services/tasks";
import { isDateKey, rupees } from "@/lib/command";
import { dec, roundMoney, type Decimal } from "@/lib/money";
import { dateOnly } from "@/lib/periods";
import { TIME_ZONE } from "@/config/brand";
import { addWorkingDays, toDateKey } from "@/lib/workdays";

const PARTNER = "Partner";
const ORDER = "PartnerOrder";
const PAYOUT = "PartnerPayout";
const LINK = "/command?tab=partners";
const AMOUNT = /^\d{1,11}(\.\d{1,2})?$/;

export const TERM_LABELS = {
  percent_of_sale: "% of sale",
  fixed: "Fixed amount",
  profit_share: "Base cost + profit share",
} as const;
export const ORDER_STATUS_LABELS = {
  to_deliver: "To deliver",
  in_progress: "In progress",
  active: "Active",
  cancelled: "Cancelled",
} as const;
export const PAYOUT_STATUS_LABELS = {
  pending_finance: "Waiting for approval",
  pending_owner: "Waiting for the CEO",
  approved: "Approved, not paid",
  paid: "Paid",
  rejected: "Rejected",
} as const;

// ─── Who may do what ─────────────────────────────────────────────────────────

async function refuse(user: UserActor, action: string, entityType: string, id: string, reason: string): Promise<never> {
  await writeAudit(prisma, { actor: user, action, entityType, entityId: id, outcome: "denied", meta: { reason } });
  throw new ForbiddenError(reason);
}

/** Owner and Admin/Ops run the orders. */
async function operations(actor: Actor, action: string, id = "new"): Promise<UserActor> {
  const { user } = await requireTab(actor, "partners");
  return user.isAdmin
    ? user
    : refuse(user, action, ORDER, id, "Only Operations or an Owner can change partner orders.");
}

/** Owner and Finance handle the ledger and payouts. */
async function finance(actor: Actor, action: string, id = "new"): Promise<UserActor> {
  const { user } = await requireTab(actor, "partners");
  return hasArea(user, "finance", "full")
    ? user
    : refuse(user, action, PAYOUT, id, "Only Finance or an Owner can do this.");
}

// ─── Partners and terms (Owner) ──────────────────────────────────────────────

export const partnerInput = z.object({
  name: z.string().trim().min(2, "Name the partner").max(120),
  services: z.string().trim().min(2, "Which services do they deliver?").max(300),
  apiStatus: z.enum(["none", "sandbox", "live"]).default("none"),
  slaDays: z.number().int().min(1, "At least 1 day").max(365).optional(),
  active: z.boolean().default(true),
});

export async function savePartner(
  actor: Actor,
  raw: z.input<typeof partnerInput>,
  existing?: { id: string; version: number },
  now: Date = new Date(),
) {
  const owner = await requireOwner(actor, { action: "partner.save", entityType: PARTNER, entityId: existing?.id });
  requireStepUp(owner, now);
  const p = partnerInput.safeParse(raw);
  if (!p.success)
    throw new ValidationError(
      p.error.issues[0]?.message ?? "Invalid partner",
      Object.fromEntries(p.error.issues.map((i) => [i.path.join(".") || "_", i.message])),
    );
  const data = { ...p.data, slaDays: p.data.slaDays ?? null };
  try {
    return await prisma.$transaction(async (tx) => {
      let id = existing?.id ?? "";
      if (existing) {
        const res = await tx.partner.updateMany({
          where: { id, version: existing.version },
          data: { ...data, version: { increment: 1 } },
        });
        if (res.count === 0) throw new ConflictError();
      } else {
        id = (await tx.partner.create({ data: { ...data, createdById: owner.userId } })).id;
      }
      await writeAudit(tx, { actor, action: "partner.save", entityType: PARTNER, entityId: id, after: data });
      await emitEvent(tx, {
        type: "partner.saved",
        entityType: PARTNER,
        entityId: id,
        actor,
        payload: { active: data.active },
      });
      return id;
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002")
      throw new ValidationError("Another partner already has this name.", { name: "Already used" });
    throw e;
  }
}

export const termInput = z
  .object({
    partnerId: z.string().min(1, "Choose the partner"),
    /** Empty = every service this partner has no terms of its own for. */
    catalogItemId: z.string().optional(),
    kind: z.enum(["percent_of_sale", "fixed", "profit_share"], { message: "Choose how they are paid" }),
    pct: z
      .string()
      .regex(/^\d{1,3}(\.\d{1,2})?$/, "Enter the percentage")
      .optional(),
    fixedAmount: z.string().regex(AMOUNT, "Enter the amount in LKR").optional(),
    baseCost: z.string().regex(AMOUNT, "Enter the base cost in LKR").optional(),
    directCost: z.string().regex(AMOUNT, "Enter the direct costs in LKR").optional(),
    effectiveFrom: z.string().refine(isDateKey, "Pick the start date"),
    note: z.string().trim().max(300).optional(),
  })
  .superRefine((v, ctx) => {
    const need = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
    if (v.kind !== "fixed" && (v.pct === undefined || Number(v.pct) <= 0 || Number(v.pct) > 100))
      need("pct", "Enter a percentage above 0, up to 100");
    if (v.kind === "fixed" && (v.fixedAmount === undefined || Number(v.fixedAmount) <= 0))
      need("fixedAmount", "Enter the amount in LKR");
    if (v.kind === "profit_share" && v.baseCost === undefined)
      need("baseCost", "Enter the base cost in LKR (0 if none)");
  });

/** Terms are never changed: new terms with a later start date replace them for deals won from then on. */
export async function addPartnerTerm(actor: Actor, raw: z.input<typeof termInput>, now: Date = new Date()) {
  const owner = await requireOwner(actor, { action: "partner.term", entityType: PARTNER, entityId: raw.partnerId });
  requireStepUp(owner, now);
  const p = termInput.safeParse(raw);
  if (!p.success)
    throw new ValidationError(
      p.error.issues[0]?.message ?? "Invalid terms",
      Object.fromEntries(p.error.issues.map((i) => [i.path.join(".") || "_", i.message])),
    );
  const v = p.data;
  const [partner, item] = await Promise.all([
    prisma.partner.findUnique({ where: { id: v.partnerId }, select: { id: true } }),
    v.catalogItemId
      ? prisma.serviceCatalogItem.findUnique({ where: { id: v.catalogItemId }, select: { id: true } })
      : null,
  ]);
  if (!partner) throw new NotFoundError("Partner not found.");
  if (v.catalogItemId && !item)
    throw new ValidationError("Choose a service from the catalogue.", { catalogItemId: "Not found" });
  const shared = v.kind === "profit_share";
  return prisma.$transaction(async (tx) => {
    const row = await tx.partnerTerm.create({
      data: {
        partnerId: v.partnerId,
        catalogItemId: v.catalogItemId ?? null,
        kind: v.kind,
        pct: v.kind === "fixed" ? null : dec(v.pct!),
        fixedAmount: v.kind === "fixed" ? dec(v.fixedAmount!) : null,
        baseCost: shared ? dec(v.baseCost!) : null,
        directCost: shared ? dec(v.directCost ?? "0") : null,
        effectiveFrom: dateOnly(v.effectiveFrom),
        note: v.note || null,
        createdById: owner.userId,
      },
    });
    await writeAudit(tx, {
      actor,
      action: "partner.term",
      entityType: PARTNER,
      entityId: v.partnerId,
      after: {
        termId: row.id,
        kind: row.kind,
        pct: row.pct?.toString(),
        fixedAmount: row.fixedAmount?.toString(),
        baseCost: row.baseCost?.toString(),
        directCost: row.directCost?.toString(),
        effectiveFrom: v.effectiveFrom,
        catalogItemId: row.catalogItemId,
      },
    });
    await emitEvent(tx, {
      type: "partner.saved",
      entityType: PARTNER,
      entityId: v.partnerId,
      actor,
      payload: { termId: row.id },
    });
    return row;
  });
}

// ─── What an order is worth ──────────────────────────────────────────────────

export interface Terms {
  kind: PartnerOrder["kind"];
  pct: Decimal | null;
  fixedAmount: Decimal | null;
  baseCost: Decimal | null;
  directCost: Decimal | null;
}

/** The partner's full due once the client has paid everything, for a line worth `sale` (LKR, before tax). */
export function fullDue(t: Terms, sale: Decimal): Decimal {
  switch (t.kind) {
    case "percent_of_sale":
      return roundMoney(sale.times(t.pct ?? 0).dividedBy(100));
    case "fixed":
      return roundMoney(t.fixedAmount ?? 0);
    case "profit_share": {
      // Page 21: profit = sale − base cost − direct costs; a loss is not shared, the base cost is still due.
      const base = t.baseCost ?? dec(0);
      const profit = sale.minus(base).minus(t.directCost ?? 0);
      return roundMoney(base.plus(profit.gt(0) ? profit.times(t.pct ?? 0).dividedBy(100) : 0));
    }
  }
}

/** Share of the deal the client has paid, 0..1. A written-off invoice stays unpaid: no cash, no commission. */
export function paidShare(invoices: { total: Decimal; amountPaid: Decimal; credited: Decimal }[]): Decimal {
  const billed = invoices.reduce((t, i) => t.plus(i.total).minus(i.credited), dec(0));
  if (billed.lte(0)) return dec(0);
  const share = invoices.reduce((t, i) => t.plus(i.amountPaid), dec(0)).dividedBy(billed);
  return share.gt(1) ? dec(1) : share.lt(0) ? dec(0) : share;
}

/**
 * Bring the ledger in line with the cash received for these deals: add the difference as an accrual or a
 * reversal. Safe to run again (the difference is then zero); one run per deal at a time.
 */
export async function reconcilePartnerOrders(tx: Tx, dealIds: string[], now: Date = new Date()): Promise<number> {
  let changes = 0;
  for (const dealId of [...new Set(dealIds)].sort()) {
    const orders = await tx.partnerOrder.findMany({ where: { dealId } });
    if (!orders.length) continue;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`partner-deal:${dealId}`}))`;
    const [deal, invoices, sums] = await Promise.all([
      tx.deal.findUniqueOrThrow({
        where: { id: dealId },
        select: {
          number: true,
          finalValue: true,
          fxRate: true,
          cancelledAt: true,
          lines: { select: { id: true, lineTotal: true } },
        },
      }),
      tx.invoice.findMany({
        where: { dealId, kind: { not: "recurring" }, status: { not: "void" } },
        select: {
          total: true,
          amountPaid: true,
          creditNotes: { where: { status: "approved" }, select: { amount: true } },
        },
      }),
      tx.partnerLedgerEntry.groupBy({
        by: ["orderId"],
        where: { orderId: { in: orders.map((o) => o.id) }, type: { in: ["accrual", "reversal"] } },
        _sum: { amount: true },
      }),
    ]);
    const share = deal.cancelledAt
      ? dec(0)
      : paidShare(
          invoices.map((i) => ({
            total: i.total,
            amountPaid: i.amountPaid,
            credited: i.creditNotes.reduce((t, c) => t.plus(c.amount), dec(0)),
          })),
        );
    const worth = new Map(
      splitByLines(
        roundMoney(deal.finalValue.times(deal.fxRate)),
        deal.lines.map((l) => ({ productId: l.id, amount: l.lineTotal })),
      ).map((x) => [x.id, x.value]),
    );
    const booked = new Map(sums.map((s) => [s.orderId, s._sum.amount ?? dec(0)]));
    for (const o of orders) {
      const target =
        o.status === "cancelled" ? dec(0) : roundMoney(fullDue(o, worth.get(o.dealLineId) ?? dec(0)).times(share));
      const diff = target.minus(booked.get(o.id) ?? 0);
      if (diff.isZero()) continue;
      const type = diff.gt(0) ? "accrual" : "reversal";
      const row = await tx.partnerLedgerEntry.create({
        data: {
          partnerId: o.partnerId,
          orderId: o.id,
          type,
          amount: diff,
          month: toDateKey(now, TIME_ZONE).slice(0, 7),
          reason: `${type === "accrual" ? "Cash received for" : "Cash no longer held for"} ${deal.number}`,
          createdAt: now,
        },
      });
      await writeAudit(tx, {
        actor: { kind: "system", job: "partner-ledger" },
        action: `partner.${type}`,
        entityType: ORDER,
        entityId: o.id,
        after: { entryId: row.id, amount: diff.toFixed(2) },
      });
      changes++;
    }
  }
  return changes;
}

/** Event handler: a payment was recorded or bounced (payload.invoiceIds), or a deal was cancelled. */
export async function reconcileFromEvent(
  tx: Tx,
  e: { type: string; entityId: string; payload: unknown; occurredAt: Date },
) {
  if (e.type === "deal.cancelled") {
    const open = await tx.partnerOrder.findMany({
      where: { dealId: e.entityId, status: { not: "cancelled" } },
      select: { id: true },
    });
    for (const o of open) {
      await tx.partnerOrder.update({
        where: { id: o.id },
        data: {
          status: "cancelled",
          ownerId: null,
          nextAction: null,
          nextActionDueAt: null,
          version: { increment: 1 },
        },
      });
      await closeTasksFor(tx, ORDER, o.id, "cancelled", e.occurredAt);
    }
    await reconcilePartnerOrders(tx, [e.entityId], e.occurredAt);
    return;
  }
  const ids = (e.payload as { invoiceIds?: unknown } | null)?.invoiceIds;
  if (!Array.isArray(ids)) return;
  const invoices = await tx.invoice.findMany({
    where: { id: { in: ids.filter((x): x is string => typeof x === "string") }, dealId: { not: null } },
    select: { dealId: true },
  });
  await reconcilePartnerOrders(
    tx,
    invoices.map((i) => i.dealId!),
    e.occurredAt,
  );
}

// ─── Orders (Owner, Admin/Ops) ───────────────────────────────────────────────

export async function createPartnerOrder(
  actor: Actor,
  input: { partnerId: string; dealLineId: string; dueOn?: string },
  now: Date = new Date(),
) {
  const user = await operations(actor, "partner.order");
  if (input.dueOn && !isDateKey(input.dueOn))
    throw new ValidationError("Pick the delivery date.", { dueOn: "Invalid" });
  const [partner, line] = await Promise.all([
    prisma.partner.findFirst({
      where: { id: input.partnerId, active: true },
      include: { terms: { orderBy: [{ effectiveFrom: "desc" }, { createdAt: "desc" }] } },
    }),
    prisma.dealLine.findUnique({
      where: { id: input.dealLineId },
      include: { deal: { select: { id: true, wonAt: true, cancelledAt: true } } },
    }),
  ]);
  if (!partner) throw new ValidationError("Choose an active partner.", { partnerId: "Not found" });
  if (!line || !line.deal.wonAt || line.deal.cancelledAt)
    throw new ValidationError("Choose a sold line of a deal that is still on.", { dealLineId: "Not found" });
  // Page 21: an order keeps the rule it was sold under. A service's own terms win over the partner's general ones.
  const wonOn = dateOnly(toDateKey(line.deal.wonAt, TIME_ZONE));
  const inForce = partner.terms.filter((t) => t.effectiveFrom <= wonOn);
  const term =
    inForce.find((t) => t.catalogItemId !== null && t.catalogItemId === line.catalogItemId) ??
    inForce.find((t) => t.catalogItemId === null);
  if (!term)
    throw new ValidationError(
      "This partner has no terms for this service on the day the deal was won. An Owner adds them first.",
    );
  const cal = await loadCalendar();
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`partner-deal:${line.dealId}`}))`;
    if (
      await tx.partnerOrder.findFirst({
        where: { dealLineId: line.id, status: { not: "cancelled" } },
        select: { id: true },
      })
    )
      throw new ValidationError("This line already has a partner. Cancel that order first.");
    const order = await tx.partnerOrder.create({
      data: {
        partnerId: partner.id,
        dealId: line.dealId,
        dealLineId: line.id,
        termId: term.id,
        kind: term.kind,
        pct: term.pct,
        fixedAmount: term.fixedAmount,
        baseCost: term.baseCost,
        directCost: term.directCost,
        sentAt: now,
        dueOn: input.dueOn ? dateOnly(input.dueOn) : null,
        createdById: user.userId,
        ownerId: user.userId,
        nextAction: "Confirm the partner has started",
        nextActionDueAt: addWorkingDays(now, 1, cal),
      },
    });
    await createSystemTask(tx, {
      sourceKey: `partner-order:${order.id}`,
      source: "partners",
      title: `${partner.name}: confirm the order has started`,
      ownerId: user.userId,
      dueAt: addWorkingDays(now, 1, cal),
      relatedEntityType: ORDER,
      relatedEntityId: order.id,
      link: LINK,
    });
    await writeAudit(tx, {
      actor,
      action: "partner.order",
      entityType: ORDER,
      entityId: order.id,
      after: { partnerId: partner.id, dealLineId: line.id, termId: term.id },
    });
    await emitEvent(tx, {
      type: "partner.order_changed",
      entityType: ORDER,
      entityId: order.id,
      actor,
      payload: { status: "to_deliver" },
    });
    // The client may have paid already.
    await reconcilePartnerOrders(tx, [line.dealId], now);
    return order;
  });
}

const NEXT_STATUS: Record<PartnerOrder["status"], PartnerOrder["status"][]> = {
  to_deliver: ["in_progress", "cancelled"],
  in_progress: ["active", "cancelled"],
  active: ["cancelled"],
  cancelled: [],
};

export async function setPartnerOrderStatus(
  actor: Actor,
  id: string,
  input: { status: string; version: number },
  now: Date = new Date(),
) {
  await operations(actor, "partner.order_status", id);
  const order = await prisma.partnerOrder.findUnique({ where: { id } });
  if (!order) throw new NotFoundError("Order not found.");
  const to = NEXT_STATUS[order.status].find((s) => s === input.status);
  if (!to)
    throw new ValidationError(`An order that is ${ORDER_STATUS_LABELS[order.status].toLowerCase()} can't become that.`);
  const cal = await loadCalendar();
  const open = to === "in_progress";
  await prisma.$transaction(async (tx) => {
    const res = await tx.partnerOrder.updateMany({
      where: { id, version: input.version, status: order.status },
      data: {
        status: to,
        ...(to === "active" ? { deliveredAt: now } : {}),
        ...(open
          ? { nextAction: "Confirm the delivery", nextActionDueAt: order.dueOn ?? addWorkingDays(now, 5, cal) }
          : { ownerId: null, nextAction: null, nextActionDueAt: null }),
        version: { increment: 1 },
      },
    });
    if (res.count === 0) throw new ConflictError();
    await closeTasksFor(tx, ORDER, id, to === "cancelled" ? "cancelled" : "done", now);
    await writeAudit(tx, {
      actor,
      action: "partner.order_status",
      entityType: ORDER,
      entityId: id,
      before: { status: order.status },
      after: { status: to },
    });
    await emitEvent(tx, {
      type: "partner.order_changed",
      entityType: ORDER,
      entityId: id,
      actor,
      payload: { status: to },
    });
    if (to === "cancelled") await reconcilePartnerOrders(tx, [order.dealId], now);
  });
}

// ─── Ledger (Owner, Finance) ─────────────────────────────────────────────────

/** A correction or a settled dispute: a new signed line with a reason, never an edit. */
export async function adjustPartnerLedger(
  actor: Actor,
  input: { partnerId: string; amount: string; reason: string },
  now: Date = new Date(),
) {
  const user = await finance(actor, "partner.adjust", input.partnerId);
  requireStepUp(user, now);
  if (!/^-?\d{1,11}(\.\d{1,2})?$/.test(input.amount) || dec(input.amount).isZero())
    throw new ValidationError("Enter the amount in LKR (negative to take away).", { amount: "Invalid" });
  if (input.reason.trim().length < 5)
    throw new ValidationError("Give the reason (at least 5 characters).", { reason: "Required" });
  if (!(await prisma.partner.findUnique({ where: { id: input.partnerId }, select: { id: true } })))
    throw new NotFoundError("Partner not found.");
  await prisma.$transaction(async (tx) => {
    const row = await tx.partnerLedgerEntry.create({
      data: {
        partnerId: input.partnerId,
        type: "adjustment",
        amount: dec(input.amount),
        month: toDateKey(now, TIME_ZONE).slice(0, 7),
        reason: input.reason.trim().slice(0, 300),
        createdById: user.userId,
        createdAt: now,
      },
    });
    await writeAudit(tx, {
      actor,
      action: "partner.adjust",
      entityType: PARTNER,
      entityId: input.partnerId,
      after: { entryId: row.id, amount: input.amount },
      meta: { reason: input.reason.trim() },
    });
    await emitEvent(tx, {
      type: "partner.ledger_changed",
      entityType: PARTNER,
      entityId: input.partnerId,
      actor,
      payload: { entryId: row.id },
    });
  });
}

/** Hold a disputed line (or release it). The line keeps its amount; it only stays out of payouts meanwhile. */
export async function holdPartnerEntry(
  actor: Actor,
  id: string,
  input: { hold: boolean; reason: string },
  now: Date = new Date(),
) {
  await finance(actor, "partner.hold", id);
  const row = await prisma.partnerLedgerEntry.findUnique({ where: { id } });
  if (!row) throw new NotFoundError("Ledger line not found.");
  if (row.type === "payout") throw new ValidationError("A payout can't be held.");
  if (row.payoutId) throw new ValidationError("This line is already in a payout.");
  if (!!row.heldAt === input.hold)
    throw new ValidationError(input.hold ? "This line is already held." : "This line isn't held.");
  if (input.reason.trim().length < 5)
    throw new ValidationError("Give the reason (at least 5 characters).", { reason: "Required" });
  await prisma.$transaction(async (tx) => {
    const res = await tx.partnerLedgerEntry.updateMany({
      where: { id, payoutId: null, heldAt: input.hold ? null : { not: null } },
      data: { heldAt: input.hold ? now : null },
    });
    if (res.count === 0) throw new ConflictError();
    await writeAudit(tx, {
      actor,
      action: input.hold ? "partner.hold" : "partner.release",
      entityType: PARTNER,
      entityId: row.partnerId,
      meta: { entryId: id, reason: input.reason.trim() },
    });
    await emitEvent(tx, {
      type: "partner.ledger_changed",
      entityType: PARTNER,
      entityId: row.partnerId,
      actor,
      payload: { entryId: id, held: input.hold },
    });
  });
}

// ─── Payouts (Owner, Finance) ────────────────────────────────────────────────

const userIsOwner = async (userId: string) =>
  !!(await prisma.roleAssignment.findFirst({ where: { userId, role: { key: "owner" } }, select: { id: true } }));

async function reviewer(tx: Tx, role: "finance" | "owner", exclude: string[]): Promise<string | null> {
  const find = (key: string) =>
    tx.user.findFirst({
      where: { status: "active", id: { notIn: exclude }, roles: { some: { role: { key } } } },
      orderBy: { createdAt: "asc" },
      select: { id: true },
    });
  return (
    ((role === "finance" ? ((await find("finance")) ?? (await find("owner"))) : await find("owner")) ?? null)?.id ??
    null
  );
}

async function remind(tx: Tx, p: { id: string; version: number }, ownerId: string, title: string, now: Date) {
  const cal = await loadCalendar(tx);
  await createSystemTask(tx, {
    sourceKey: `partner-payout:${p.id}:${p.version}`,
    source: "partners",
    title,
    ownerId,
    dueAt: addWorkingDays(now, 2, cal),
    relatedEntityType: PAYOUT,
    relatedEntityId: p.id,
    link: LINK,
  });
}

/** Close the cycle: a statement of every free line up to now. Its lines are tied to it, so none is paid twice. */
export async function createPartnerPayout(actor: Actor, partnerId: string, now: Date = new Date()) {
  const user = await finance(actor, "partner.payout", partnerId);
  const partner = await prisma.partner.findUnique({ where: { id: partnerId }, select: { name: true } });
  if (!partner) throw new NotFoundError("Partner not found.");
  const { approvalLimit } = await getSetting(prisma, "finance.staffPay");
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`partner-payout:${partnerId}`}))`;
    if (
      await tx.partnerPayout.findFirst({
        where: { partnerId, status: { in: ["pending_finance", "pending_owner", "approved"] } },
        select: { id: true },
      })
    )
      throw new ValidationError("This partner has an open payout. Finish or reject it first.");
    // Never pay on a stale ledger (a credit note or write-off raises no event).
    const deals = await tx.partnerOrder.findMany({
      where: { partnerId },
      select: { dealId: true },
      distinct: ["dealId"],
    });
    await reconcilePartnerOrders(
      tx,
      deals.map((d) => d.dealId),
      now,
    );
    const lines = await tx.partnerLedgerEntry.findMany({
      where: { partnerId, payoutId: null, heldAt: null, type: { not: "payout" } },
      select: { id: true, amount: true },
    });
    const amount = lines.reduce((t, l) => t.plus(l.amount), dec(0));
    if (amount.lte(0)) throw new ValidationError("There is nothing to pay this partner now.");
    const to = await reviewer(tx, "finance", [user.userId]);
    if (!to)
      throw new ValidationError("Nobody else can approve this payout. Add a second Finance person or Owner first.");
    const cal = await loadCalendar(tx);
    const row = await tx.partnerPayout.create({
      data: {
        partnerId,
        amount,
        ownerRequired: amount.gt(approvalLimit),
        createdById: user.userId,
        ownerId: to,
        nextAction: "Approve or reject the payout",
        nextActionDueAt: addWorkingDays(now, 2, cal),
        createdAt: now,
      },
    });
    // A line held or taken meanwhile must not slip in: the statement and its lines have to match exactly.
    const taken = await tx.partnerLedgerEntry.updateMany({
      where: { id: { in: lines.map((l) => l.id) }, payoutId: null, heldAt: null },
      data: { payoutId: row.id },
    });
    if (taken.count !== lines.length) throw new ConflictError();
    await remind(tx, row, to, `${partner.name}: a payout is waiting for your approval`, now);
    await writeAudit(tx, {
      actor,
      action: "partner.payout",
      entityType: PAYOUT,
      entityId: row.id,
      after: { partnerId, amount: amount.toFixed(2), lines: lines.length, ownerRequired: row.ownerRequired },
    });
    await emitEvent(tx, {
      type: "partner.payout_changed",
      entityType: PAYOUT,
      entityId: row.id,
      actor,
      payload: { status: row.status },
    });
    return row;
  });
}

async function payoutToDecide(actor: Actor, id: string, action: string) {
  const user = await finance(actor, action, id);
  const row = await prisma.partnerPayout.findUnique({
    where: { id },
    include: { partner: { select: { name: true } } },
  });
  if (!row) throw new NotFoundError("Payout not found.");
  if (row.status !== "pending_finance" && row.status !== "pending_owner")
    throw new ValidationError(`This payout is already ${PAYOUT_STATUS_LABELS[row.status].toLowerCase()}.`);
  return { user, row };
}

export async function approvePartnerPayout(actor: Actor, id: string, version: number, now: Date = new Date()) {
  const { user, row } = await payoutToDecide(actor, id, "partner.payout_approve");
  if (row.createdById === user.userId)
    return refuse(user, "partner.payout_approve", PAYOUT, id, "You can't approve a payout you made.");
  if (row.status === "pending_owner" && !user.isOwner)
    return refuse(user, "partner.payout_approve", PAYOUT, id, "This payout needs the CEO.");
  requireStepUp(user, now);
  const done = user.isOwner || !row.ownerRequired || (await userIsOwner(row.createdById));
  const next = done ? "approved" : "pending_owner";
  return prisma.$transaction(async (tx) => {
    const to =
      next === "approved"
        ? ((await reviewer(tx, "finance", [])) ?? user.userId)
        : await reviewer(tx, "owner", [row.createdById, user.userId]);
    if (!to) throw new ValidationError("No Owner can approve this payout.");
    const cal = await loadCalendar(tx);
    const res = await tx.partnerPayout.updateMany({
      where: { id, version, status: row.status },
      data: {
        status: next,
        ...(row.status === "pending_finance" ? { financeApprovedById: user.userId, financeApprovedAt: now } : {}),
        ...(user.isOwner ? { ownerApprovedById: user.userId, ownerApprovedAt: now } : {}),
        ownerId: to,
        nextAction: next === "approved" ? "Pay the partner and record it" : "CEO approval",
        nextActionDueAt: addWorkingDays(now, next === "approved" ? 5 : 2, cal),
        version: { increment: 1 },
      },
    });
    if (res.count === 0) throw new ConflictError();
    await closeTasksFor(tx, PAYOUT, id, "done", now);
    await remind(
      tx,
      { id, version: version + 1 },
      to,
      next === "approved"
        ? `${row.partner.name}: an approved payout is ready to pay`
        : `${row.partner.name}: a payout needs the CEO's approval`,
      now,
    );
    await writeAudit(tx, {
      actor,
      action: "partner.payout_approve",
      entityType: PAYOUT,
      entityId: id,
      before: { status: row.status },
      after: { status: next },
    });
    await emitEvent(tx, {
      type: "partner.payout_changed",
      entityType: PAYOUT,
      entityId: id,
      actor,
      payload: { status: next },
    });
    return next;
  });
}

/** Rejecting (or its maker withdrawing it) frees the lines for the next payout. */
export async function rejectPartnerPayout(
  actor: Actor,
  id: string,
  input: { reason: string; version: number },
  now: Date = new Date(),
) {
  const { user, row } = await payoutToDecide(actor, id, "partner.payout_reject");
  if (row.createdById !== user.userId && row.status === "pending_owner" && !user.isOwner)
    return refuse(user, "partner.payout_reject", PAYOUT, id, "This payout needs the CEO.");
  const reason = input.reason.trim();
  if (reason.length < 5) throw new ValidationError("Give the reason (at least 5 characters).", { reason: "Required" });
  await prisma.$transaction(async (tx) => {
    const res = await tx.partnerPayout.updateMany({
      where: { id, version: input.version, status: row.status },
      data: {
        status: "rejected",
        rejectReason: reason.slice(0, 300),
        ownerId: null,
        nextAction: null,
        nextActionDueAt: null,
        version: { increment: 1 },
      },
    });
    if (res.count === 0) throw new ConflictError();
    await tx.partnerLedgerEntry.updateMany({ where: { payoutId: id }, data: { payoutId: null } });
    await closeTasksFor(tx, PAYOUT, id, "cancelled", now);
    await writeAudit(tx, {
      actor,
      action: "partner.payout_reject",
      entityType: PAYOUT,
      entityId: id,
      before: { status: row.status },
      after: { status: "rejected" },
      meta: { reason },
    });
    await emitEvent(tx, {
      type: "partner.payout_changed",
      entityType: PAYOUT,
      entityId: id,
      actor,
      payload: { status: "rejected" },
    });
  });
}

export async function markPartnerPayoutPaid(
  actor: Actor,
  id: string,
  input: { paidOn: string; reference: string; version: number },
  now: Date = new Date(),
) {
  const user = await finance(actor, "partner.payout_pay", id);
  requireStepUp(user, now);
  const row = await prisma.partnerPayout.findUnique({ where: { id } });
  if (!row) throw new NotFoundError("Payout not found.");
  if (row.status !== "approved")
    throw new ValidationError(
      `Only an approved payout can be paid; this one is ${PAYOUT_STATUS_LABELS[row.status].toLowerCase()}.`,
    );
  if (!isDateKey(input.paidOn) || input.paidOn > toDateKey(now, TIME_ZONE))
    throw new ValidationError("Enter the date it was paid.", { paidOn: "Invalid" });
  if (input.reference.trim().length < 2)
    throw new ValidationError("Enter the bank reference.", { reference: "Required" });
  await assertPeriodOpen(prisma, dateOnly(input.paidOn));
  await prisma.$transaction(async (tx) => {
    const res = await tx.partnerPayout.updateMany({
      where: { id, version: input.version, status: "approved" },
      data: {
        status: "paid",
        paidOn: dateOnly(input.paidOn),
        reference: input.reference.trim().slice(0, 120),
        paidById: user.userId,
        ownerId: null,
        nextAction: null,
        nextActionDueAt: null,
        version: { increment: 1 },
      },
    });
    if (res.count === 0) throw new ConflictError();
    await tx.partnerLedgerEntry.create({
      data: {
        partnerId: row.partnerId,
        type: "payout",
        amount: row.amount.negated(),
        month: input.paidOn.slice(0, 7),
        reason: `Payout LKR ${rupees(row.amount)}, ${input.reference.trim().slice(0, 120)}`,
        payoutId: id,
        createdById: user.userId,
        createdAt: now,
      },
    });
    await closeTasksFor(tx, PAYOUT, id, "done", now);
    await writeAudit(tx, {
      actor,
      action: "partner.payout_pay",
      entityType: PAYOUT,
      entityId: id,
      before: { status: "approved" },
      after: { status: "paid", paidOn: input.paidOn },
    });
    await emitEvent(tx, {
      type: "partner.payout_changed",
      entityType: PAYOUT,
      entityId: id,
      actor,
      payload: { status: "paid" },
    });
  });
}
