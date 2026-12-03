/**
 * Vendors (VEN-01): profile, contract, payment terms, renewal/expiry,
 * contacts, rating 1–5, linked expenses YTD. A new vendor needs Owner
 * approval (5.6) — expenses with an unapproved vendor route to the Owner.
 */
import { z } from "zod";
import { prisma } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { ConflictError, NotFoundError, ValidationError } from "@/server/errors";
import { requireArea, requireHuman } from "@/server/policies/access";
import type { Actor } from "@/server/policies/actor";
import { requestApproval } from "@/server/services/approvals";
import { allocateNumber } from "@/server/services/numbering";
import type { Tx } from "@/server/db";

const ENTITY = "Vendor";

const contact = z.object({
  name: z.string().trim().min(1).max(120),
  email: z.string().trim().email().optional().or(z.literal("")),
  phone: z.string().trim().max(40).optional(),
});

export const vendorInput = z.object({
  name: z.string().trim().min(2, "Name the vendor").max(160),
  serviceProvided: z.string().trim().min(2, "What do they provide?").max(200),
  contacts: z.array(contact).max(10).default([]),
  paymentTerms: z.string().trim().max(120).optional(),
  contractUrl: z.string().trim().url("Use a full https:// link").optional().or(z.literal("")),
  contractExpiry: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .or(z.literal("")),
  ownerId: z.string().optional(),
  notes: z.string().trim().max(2000).optional(),
});
export type VendorInput = z.input<typeof vendorInput>;

function parse(raw: unknown) {
  const p = vendorInput.safeParse(raw);
  if (!p.success) throw new ValidationError(p.error.issues[0]?.message ?? "Invalid vendor");
  return p.data;
}

const toData = (v: ReturnType<typeof parse>) => ({
  name: v.name,
  serviceProvided: v.serviceProvided,
  contacts: v.contacts.map((c) => ({ name: c.name, email: c.email || null, phone: c.phone || null })),
  paymentTerms: v.paymentTerms || null,
  contractUrl: v.contractUrl || null,
  contractExpiry: v.contractExpiry ? new Date(`${v.contractExpiry}T00:00:00Z`) : null,
  ownerId: v.ownerId || null,
  notes: v.notes || null,
});

/** Create a vendor (Admin/Ops, Finance or Owner) and request Owner approval for it. */
export async function createVendor(actor: Actor, raw: VendorInput, now: Date = new Date()) {
  const ctx = { action: "vendor.create", entityType: ENTITY };
  const user = await requireHuman(actor, ctx);
  await requireArea(actor, "vendors", "full", ctx);
  const v = parse(raw);
  const dup = await prisma.vendor.findFirst({
    where: { name: { equals: v.name, mode: "insensitive" } },
    select: { number: true },
  });
  if (dup) throw new ValidationError(`${v.name} is already vendor ${dup.number} — link to it instead.`);
  const vendor = await prisma.$transaction(async (tx) => {
    const row = await tx.vendor.create({
      data: {
        ...toData(v),
        number: await allocateNumber(tx, "VEN", now),
        createdById: user.userId,
        status: "pending_approval",
      },
    });
    await writeAudit(tx, { actor, action: "vendor.create", entityType: ENTITY, entityId: row.id, after: row });
    return row;
  });
  // 5.6: new vendor → Owner. An Owner creating it still needs a second Owner (no self-approval);
  // with a single Owner the vendor stays pending until one is added.
  try {
    const approval = await requestApproval(
      actor,
      {
        type: "new_vendor",
        subjectType: ENTITY,
        subjectId: vendor.id,
        title: `New vendor: ${vendor.name}`,
        reason: `${vendor.serviceProvided}${vendor.paymentTerms ? ` · terms: ${vendor.paymentTerms}` : ""}`,
      },
      now,
    );
    await prisma.vendor.update({ where: { id: vendor.id }, data: { approvalRequestId: approval.id } });
  } catch (e) {
    if (!(e instanceof ValidationError)) throw e;
  }
  return prisma.vendor.findUniqueOrThrow({ where: { id: vendor.id } });
}

export async function updateVendor(actor: Actor, id: string, raw: VendorInput, version: number) {
  const ctx = { action: "vendor.update", entityType: ENTITY, entityId: id };
  await requireHuman(actor, ctx);
  await requireArea(actor, "vendors", "full", ctx);
  const v = parse(raw);
  const before = await prisma.vendor.findUnique({ where: { id } });
  if (!before) throw new NotFoundError("Vendor not found.");
  return prisma.$transaction(async (tx) => {
    const res = await tx.vendor.updateMany({
      where: { id, version },
      data: { ...toData(v), version: { increment: 1 } },
    });
    if (res.count === 0) throw new ConflictError();
    const after = await tx.vendor.findUniqueOrThrow({ where: { id } });
    await writeAudit(tx, { actor, action: "vendor.update", entityType: ENTITY, entityId: id, before, after });
    return after;
  });
}

/** VEN-01 (ADDED): rate 1–5 after an engagement. */
export async function rateVendor(actor: Actor, id: string, rating: number) {
  const ctx = { action: "vendor.rate", entityType: ENTITY, entityId: id };
  await requireHuman(actor, ctx);
  await requireArea(actor, "vendors", "limited", ctx);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw new ValidationError("Rate from 1 to 5.");
  await prisma.$transaction(async (tx) => {
    await tx.vendor.update({ where: { id }, data: { rating } });
    await writeAudit(tx, { actor, action: "vendor.rate", entityType: ENTITY, entityId: id, after: { rating } });
  });
}

export async function setVendorActive(actor: Actor, id: string, active: boolean) {
  const ctx = { action: "vendor.status", entityType: ENTITY, entityId: id };
  await requireHuman(actor, ctx);
  await requireArea(actor, "vendors", "full", ctx);
  const v = await prisma.vendor.findUnique({ where: { id } });
  if (!v) throw new NotFoundError("Vendor not found.");
  if (active && v.status === "pending_approval")
    throw new ValidationError("This vendor is still waiting for Owner approval.");
  await prisma.$transaction(async (tx) => {
    await tx.vendor.update({ where: { id }, data: { status: active ? "approved" : "inactive" } });
    await writeAudit(tx, {
      actor,
      action: active ? "vendor.activate" : "vendor.deactivate",
      entityType: ENTITY,
      entityId: id,
    });
  });
}

/** Event handlers: the Owner's decision on a new vendor. */
export async function applyVendorDecision(tx: Tx, vendorId: string, approved: boolean) {
  await tx.vendor.updateMany({
    where: { id: vendorId, status: "pending_approval" },
    data: { status: approved ? "approved" : "inactive" },
  });
}

export async function listVendors(actor: Actor, filter: { q?: string; status?: string } = {}, now: Date = new Date()) {
  await requireArea(actor, "vendors", "limited", { action: "vendor.list", entityType: ENTITY });
  const q = filter.q?.trim();
  const vendors = await prisma.vendor.findMany({
    where: {
      ...(filter.status ? { status: filter.status } : {}),
      ...(q
        ? {
            OR: [
              { name: { contains: q, mode: "insensitive" } },
              { serviceProvided: { contains: q, mode: "insensitive" } },
            ],
          }
        : {}),
    },
    orderBy: { name: "asc" },
    take: 500,
  });
  // VEN-01 (ADDED): linked expenses total, year to date, in LKR.
  const yearStart = new Date(Date.UTC(now.getUTCFullYear(), 0, 1));
  const totals = await prisma.expense.groupBy({
    by: ["vendorId"],
    where: {
      vendorId: { in: vendors.map((v) => v.id) },
      date: { gte: yearStart },
      status: { in: ["approved", "paid"] },
      deletedAt: null,
    },
    _sum: { baseAmount: true },
  });
  const ytd = new Map(totals.map((t) => [t.vendorId, t._sum.baseAmount]));
  return vendors.map((v) => ({ ...v, spendYtd: ytd.get(v.id) ?? null }));
}

export async function getVendor(actor: Actor, id: string) {
  await requireArea(actor, "vendors", "limited", { action: "vendor.view", entityType: ENTITY, entityId: id });
  const vendor = await prisma.vendor.findUnique({
    where: { id },
    include: {
      expenses: {
        where: { deletedAt: null },
        orderBy: { date: "desc" },
        take: 20,
        include: { category: { select: { name: true } } },
      },
      renewals: { where: { deletedAt: null }, select: { id: true, name: true, renewalDate: true, status: true } },
      recurringExpenses: {
        where: { active: true },
        select: { id: true, name: true, amount: true, currency: true, cycle: true },
      },
    },
  });
  if (!vendor) throw new NotFoundError("Vendor not found.");
  return vendor;
}

/** Picker: vendors an expense can be recorded against (pending ones route to the Owner). */
export async function vendorOptions(actor: Actor) {
  await requireHuman(actor, { action: "vendor.options", entityType: ENTITY });
  return prisma.vendor.findMany({
    where: { status: { in: ["approved", "pending_approval"] } },
    select: { id: true, name: true, status: true },
    orderBy: { name: "asc" },
  });
}
