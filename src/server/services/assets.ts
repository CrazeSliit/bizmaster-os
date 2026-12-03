/**
 * Assets (AST-01, AST-02, HR-S9).
 *
 *  • register: tag (AST number), type, model, serial, purchase, vendor, warranty,
 *    condition; a warranty expiry becomes a renewal (60 / 30 / 7-day reminders)
 *  • assignment history with condition out / in; return on offboarding
 *  • lost or damaged → written off only with approval (asset_write_off)
 *  • everyone sees the equipment assigned to them (11.2 self-service)
 */
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma, type Tx } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { hasArea, requireArea, requireHuman } from "@/server/policies/access";
import type { Actor } from "@/server/policies/actor";
import { requestApproval } from "@/server/services/approvals";
import { loadCalendar } from "@/server/services/calendar";
import { allocateNumber } from "@/server/services/numbering";
import { addWorkingDays } from "@/lib/workdays";
import { dec } from "@/lib/money";
import { dateOnly } from "@/lib/periods";
import { myEmployee } from "@/server/services/hr/employees";

const ENTITY = "Asset";
const CONDITIONS = ["new", "good", "fair", "poor", "damaged"] as const;
export const ASSET_TYPES = [
  "laptop",
  "desktop",
  "phone",
  "tablet",
  "monitor",
  "printer",
  "network",
  "furniture",
  "other",
] as const;

async function manager(actor: Actor, action: string, entityId?: string) {
  const ctx = { action, entityType: ENTITY, entityId };
  const user = await requireHuman(actor, ctx);
  await requireArea(actor, "assets", "full", ctx);
  return user;
}

export const assetInput = z.object({
  type: z.enum(ASSET_TYPES),
  model: z.string().trim().min(2, "Make and model").max(160),
  serial: z.string().trim().max(120).optional(),
  purchaseDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .or(z.literal("")),
  purchaseCost: z
    .string()
    .regex(/^\d+(\.\d{1,2})?$/)
    .optional()
    .or(z.literal("")),
  currency: z.string().default("LKR"),
  vendorId: z.string().optional(),
  warrantyExpiry: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .or(z.literal("")),
  condition: z.enum(CONDITIONS).default("good"),
  notes: z.string().trim().max(1000).optional(),
});

/** HR-S9: the warranty is tracked as a renewal so the 60 / 30 / 7-day reminders reach Admin. */
async function syncWarranty(
  tx: Tx,
  asset: {
    id: string;
    tag: string;
    model: string;
    warrantyExpiry: Date | null;
    renewalId: string | null;
    vendorId: string | null;
  },
  ownerId: string,
  now: Date,
) {
  if (!asset.warrantyExpiry) return null;
  const cal = await loadCalendar(tx);
  if (asset.renewalId) {
    await tx.renewalItem.update({ where: { id: asset.renewalId }, data: { renewalDate: asset.warrantyExpiry } });
    return asset.renewalId;
  }
  const r = await tx.renewalItem.create({
    data: {
      kind: "warranty",
      name: `Warranty: ${asset.tag} ${asset.model}`.slice(0, 160),
      provider: "Manufacturer / vendor",
      vendorId: asset.vendorId,
      cost: 0,
      billingCycle: "annual",
      renewalDate: asset.warrantyExpiry,
      reminderOffsets: [60, 30, 7],
      status: "active",
      ownerId,
      nextAction: "Decide: extend the warranty or accept the risk",
      nextActionDueAt: addWorkingDays(now, 5, cal),
      notes: `Asset ${asset.tag}`,
    },
  });
  await tx.asset.update({ where: { id: asset.id }, data: { renewalId: r.id } });
  return r.id;
}

export async function registerAsset(actor: Actor, raw: z.input<typeof assetInput>, now: Date = new Date()) {
  const user = await manager(actor, "asset.register");
  const p = assetInput.safeParse(raw);
  if (!p.success) throw new ValidationError(p.error.issues[0]?.message ?? "Invalid asset");
  const v = p.data;
  return prisma.$transaction(async (tx) => {
    const tag = await allocateNumber(tx, "AST", now);
    const a = await tx.asset.create({
      data: {
        tag,
        type: v.type,
        model: v.model,
        serial: v.serial || null,
        purchaseDate: v.purchaseDate ? dateOnly(v.purchaseDate) : null,
        purchaseCost: v.purchaseCost ? dec(v.purchaseCost) : null,
        currency: v.currency,
        vendorId: v.vendorId || null,
        warrantyExpiry: v.warrantyExpiry ? dateOnly(v.warrantyExpiry) : null,
        condition: v.condition,
        notes: v.notes || null,
      },
    });
    await syncWarranty(tx, a, user.userId, now);
    await writeAudit(tx, {
      actor,
      action: "asset.register",
      entityType: ENTITY,
      entityId: a.id,
      after: { tag, type: a.type, model: a.model },
    });
    return tx.asset.findUniqueOrThrow({ where: { id: a.id } });
  });
}

export async function updateAsset(
  actor: Actor,
  id: string,
  raw: Partial<z.input<typeof assetInput>> & { version: number },
  now: Date = new Date(),
) {
  const user = await manager(actor, "asset.update", id);
  const p = assetInput.partial().safeParse(raw);
  if (!p.success) throw new ValidationError(p.error.issues[0]?.message ?? "Invalid asset");
  const v = p.data;
  return prisma.$transaction(async (tx) => {
    const res = await tx.asset.updateMany({
      where: { id, version: raw.version, deletedAt: null },
      data: {
        ...(v.model ? { model: v.model } : {}),
        ...(v.serial !== undefined ? { serial: v.serial || null } : {}),
        ...(v.warrantyExpiry !== undefined
          ? { warrantyExpiry: v.warrantyExpiry ? dateOnly(v.warrantyExpiry) : null }
          : {}),
        ...(v.condition ? { condition: v.condition } : {}),
        ...(v.notes !== undefined ? { notes: v.notes || null } : {}),
        version: { increment: 1 },
      },
    });
    if (res.count === 0) throw new ConflictError();
    const a = await tx.asset.findUniqueOrThrow({ where: { id } });
    await syncWarranty(tx, a, user.userId, now);
    await writeAudit(tx, { actor, action: "asset.update", entityType: ENTITY, entityId: id, after: v });
    return a;
  });
}

export async function assignAsset(
  actor: Actor,
  id: string,
  input: { employeeId: string; condition: (typeof CONDITIONS)[number]; notes?: string },
) {
  const user = await manager(actor, "asset.assign", id);
  const a = await prisma.asset.findFirst({ where: { id, deletedAt: null } });
  if (!a) throw new NotFoundError("Asset not found.");
  if (a.status === "assigned") throw new ValidationError(`${a.tag} is already assigned — record its return first.`);
  if (["lost", "disposed"].includes(a.status)) throw new ValidationError(`${a.tag} is ${a.status}.`);
  const e = await prisma.employee.findUnique({ where: { id: input.employeeId } });
  if (!e || e.status === "exited") throw new ValidationError("Choose a current employee.", { employeeId: "Invalid" });
  return prisma.$transaction(async (tx) => {
    await tx.asset.update({
      where: { id },
      data: { status: "assigned", assignedToEmployeeId: e.id, condition: input.condition, version: { increment: 1 } },
    });
    const asg = await tx.assetAssignment.create({
      data: {
        assetId: id,
        employeeId: e.id,
        conditionOut: input.condition,
        notes: input.notes || null,
        assignedById: user.userId,
      },
    });
    await tx.task.updateMany({
      where: { sourceKey: `employee:${e.id}:onboarding:equipment`, status: { in: ["open", "in_progress"] } },
      data: { status: "done", completedAt: new Date() },
    });
    await writeAudit(tx, {
      actor,
      action: "asset.assign",
      entityType: ENTITY,
      entityId: id,
      after: { employeeId: e.id, condition: input.condition },
    });
    return asg;
  });
}

export async function returnAsset(
  actor: Actor,
  id: string,
  input: { condition: (typeof CONDITIONS)[number]; notes?: string },
) {
  await manager(actor, "asset.return", id);
  const a = await prisma.asset.findFirst({ where: { id, deletedAt: null } });
  if (!a || a.status !== "assigned") throw new ValidationError("Only an assigned asset can be returned.");
  return prisma.$transaction(async (tx) => {
    const open = await tx.assetAssignment.findFirst({
      where: { assetId: id, returnedAt: null },
      orderBy: { assignedAt: "desc" },
    });
    if (open)
      await tx.assetAssignment.update({
        where: { id: open.id },
        data: {
          returnedAt: new Date(),
          conditionIn: input.condition,
          notes: [open.notes, input.notes].filter(Boolean).join("\n") || null,
        },
      });
    await tx.asset.update({
      where: { id },
      data: {
        status: input.condition === "damaged" ? "repair" : "in_stock",
        assignedToEmployeeId: null,
        condition: input.condition,
        version: { increment: 1 },
      },
    });
    await writeAudit(tx, {
      actor,
      action: "asset.return",
      entityType: ENTITY,
      entityId: id,
      after: { condition: input.condition, notes: input.notes },
    });
    return tx.asset.findUniqueOrThrow({ where: { id } });
  });
}

/** AST-02: lost or damaged beyond repair → written off only with approval. */
export async function reportLoss(
  actor: Actor,
  id: string,
  input: { kind: "lost" | "damaged"; details: string },
  now: Date = new Date(),
) {
  const user = await requireHuman(actor, { action: "asset.report_loss", entityType: ENTITY, entityId: id });
  const a = await prisma.asset.findFirst({ where: { id, deletedAt: null } });
  if (!a) throw new NotFoundError("Asset not found.");
  const own = await myEmployee(user);
  if (!hasArea(user, "assets", "full") && a.assignedToEmployeeId !== own?.id)
    throw new ForbiddenError("Report only equipment assigned to you.");
  if (input.details.trim().length < 10)
    throw new ValidationError("Describe what happened (at least 10 characters).", { details: "Required" });
  return requestApproval(
    actor,
    {
      type: "asset_write_off",
      subjectType: ENTITY,
      subjectId: id,
      title: `${input.kind === "lost" ? "Lost" : "Damaged"}: ${a.tag} ${a.model}`,
      reason: input.details.trim(),
      ...(a.purchaseCost ? { amount: a.purchaseCost.toFixed(2), currency: a.currency, fxRate: "1" } : {}),
    },
    now,
  );
}

export async function applyAssetWriteOff(tx: Tx, assetId: string, approved: boolean, approvalId: string) {
  if (!approved) return;
  const a = await tx.asset.findUnique({ where: { id: assetId } });
  if (!a || ["lost", "disposed"].includes(a.status)) return;
  const approval = await tx.approvalRequest.findUnique({ where: { id: approvalId } });
  const lost = approval?.title.startsWith("Lost");
  await tx.assetAssignment.updateMany({
    where: { assetId, returnedAt: null },
    data: { returnedAt: new Date(), conditionIn: lost ? "lost" : "damaged", notes: "Written off with approval" },
  });
  await tx.asset.update({
    where: { id: assetId },
    data: {
      status: lost ? "lost" : "disposed",
      assignedToEmployeeId: null,
      condition: "damaged",
      version: { increment: 1 },
    },
  });
  if (a.renewalId)
    await tx.renewalItem.update({
      where: { id: a.renewalId },
      data: {
        status: "cancelled",
        cancelledAt: new Date(),
        cancelledReason: "Asset written off",
        nextAction: null,
        nextActionDueAt: null,
      },
    });
  await writeAudit(tx, {
    actor: null,
    action: "asset.written_off",
    entityType: ENTITY,
    entityId: assetId,
    meta: { approvalId, lost },
  });
}

export async function listAssets(
  actor: Actor,
  filter: { view?: "all" | "assigned" | "in_stock" | "warranty" | "retired"; q?: string } = {},
) {
  const user = await requireHuman(actor, { action: "asset.list", entityType: ENTITY });
  const full = hasArea(user, "assets", "limited");
  const own = await myEmployee(user);
  const q = filter.q?.trim();
  const soon = new Date(Date.now() + 60 * 86400_000);
  const byView: Record<string, Prisma.AssetWhereInput> = {
    all: { status: { notIn: ["lost", "disposed"] } },
    assigned: { status: "assigned" },
    in_stock: { status: { in: ["in_stock", "returned", "repair"] } },
    warranty: { warrantyExpiry: { lte: soon }, status: { notIn: ["lost", "disposed"] } },
    retired: { status: { in: ["lost", "disposed"] } },
  };
  return prisma.asset.findMany({
    where: {
      deletedAt: null,
      ...(full ? byView[filter.view ?? "all"] : { assignedToEmployeeId: own?.id ?? "-" }),
      ...(q
        ? {
            OR: [
              { tag: { contains: q, mode: "insensitive" } },
              { model: { contains: q, mode: "insensitive" } },
              { serial: { contains: q, mode: "insensitive" } },
            ],
          }
        : {}),
    },
    include: {
      assignments: {
        orderBy: { assignedAt: "desc" },
        take: 1,
        include: { employee: { select: { id: true, fullName: true } } },
      },
      vendor: { select: { name: true } },
    },
    orderBy: [{ status: "asc" }, { tag: "asc" }],
    take: 500,
  });
}

export async function getAsset(actor: Actor, id: string) {
  const user = await requireHuman(actor, { action: "asset.view", entityType: ENTITY, entityId: id });
  const a = await prisma.asset.findFirst({
    where: { id, deletedAt: null },
    include: {
      assignments: {
        orderBy: { assignedAt: "desc" },
        include: { employee: { select: { id: true, fullName: true, empNo: true } } },
      },
      vendor: { select: { id: true, name: true } },
    },
  });
  if (!a) throw new NotFoundError("Asset not found.");
  const own = await myEmployee(user);
  if (!hasArea(user, "assets", "limited") && a.assignedToEmployeeId !== own?.id) throw new ForbiddenError();
  return a;
}
