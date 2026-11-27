/**
 * Access matrix editor (11.1, 11.2): Owner only, step-up, every change
 * audited. The Owner row is locked at Full so nobody can lock the business
 * out of its own system.
 */
import { z } from "zod";
import { prisma } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { emitEvent } from "@/server/events/outbox";
import { ValidationError } from "@/server/errors";
import { requireArea, requireOwner, requireStepUp } from "@/server/policies/access";
import type { Actor } from "@/server/policies/actor";
import { AREAS, ROLE_KEYS, type AccessLevel, type Area, type RoleKey } from "@/server/policies/matrix";

export type Matrix = Record<RoleKey, Record<Area, AccessLevel>>;

export async function getMatrix(actor: Actor): Promise<Matrix> {
  await requireArea(actor, "admin", "limited", { action: "access_matrix.view", entityType: "Permission" });
  return readMatrix();
}

export async function readMatrix(): Promise<Matrix> {
  const roles = await prisma.role.findMany({ include: { permissions: true } });
  const matrix = {} as Matrix;
  for (const key of ROLE_KEYS) {
    const role = roles.find((r) => r.key === key);
    matrix[key] = Object.fromEntries(
      AREAS.map((a) => [a, role?.permissions.find((p) => p.area === a)?.level ?? "none"]),
    ) as Record<Area, AccessLevel>;
  }
  return matrix;
}

const cellSchema = z.object({
  roleKey: z.enum(ROLE_KEYS),
  area: z.enum(AREAS),
  level: z.enum(["full", "limited", "none"]),
});

export async function updateMatrix(actor: Actor, cellsRaw: unknown, now: Date = new Date()) {
  const ctx = { action: "access_matrix.update", entityType: "Permission" };
  const owner = await requireOwner(actor, ctx);
  requireStepUp(owner, now);
  const parsed = z
    .array(cellSchema)
    .max(ROLE_KEYS.length * AREAS.length)
    .safeParse(cellsRaw);
  if (!parsed.success) throw new ValidationError("Invalid access matrix.");
  if (parsed.data.some((c) => c.roleKey === "owner" && c.level !== "full")) {
    throw new ValidationError("The Owner row always stays Full.");
  }

  const before = await readMatrix();
  const changes = parsed.data.filter((c) => before[c.roleKey][c.area] !== c.level);
  if (!changes.length) return { changed: 0 };

  await prisma.$transaction(async (tx) => {
    const roles = await tx.role.findMany({ where: { key: { in: changes.map((c) => c.roleKey) } } });
    for (const c of changes) {
      const role = roles.find((r) => r.key === c.roleKey)!;
      await tx.permission.upsert({
        where: { roleId_area: { roleId: role.id, area: c.area } },
        create: { roleId: role.id, area: c.area, level: c.level },
        update: { level: c.level },
      });
    }
    await writeAudit(tx, {
      actor,
      action: "access_matrix.update",
      entityType: "Permission",
      before: changes.map((c) => ({ role: c.roleKey, area: c.area, level: before[c.roleKey][c.area] })),
      after: changes.map((c) => ({ role: c.roleKey, area: c.area, level: c.level })),
    });
    await emitEvent(tx, {
      type: "access_matrix.changed",
      entityType: "Permission",
      entityId: "matrix",
      actor,
      payload: { changes: changes.length },
    });
  });
  return { changed: changes.length };
}
