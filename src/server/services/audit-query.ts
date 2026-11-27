/**
 * Reading the audit trail (5.8): Owner and Admin only; HR/Payroll entries
 * visible to the Owner only. Exports of sensitive data need a 2FA step-up
 * and are themselves audited (SEC-S5) — the same guard protects the payroll
 * CSV export in M7 (`requireSensitiveExport`).
 */
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { requireArea, requireHuman, requireStepUp } from "@/server/policies/access";
import type { Actor, UserActor } from "@/server/policies/actor";

export const auditFilterSchema = z.object({
  q: z.string().trim().max(100).optional(),
  entityType: z.string().trim().max(60).optional(),
  actorId: z.string().trim().max(60).optional(),
  outcome: z.enum(["success", "denied"]).optional(),
  from: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  to: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});
export type AuditFilter = z.input<typeof auditFilterSchema>;

export const AUDIT_PAGE_SIZE = 50;
export const AUDIT_EXPORT_LIMIT = 10_000;

function whereFor(actor: UserActor, f: z.output<typeof auditFilterSchema>): Prisma.AuditLogWhereInput {
  return {
    // HR / payroll audit — Owner only (5.8).
    ...(actor.isOwner ? {} : { sensitivity: "normal" }),
    ...(f.entityType ? { entityType: f.entityType } : {}),
    ...(f.actorId ? { actorId: f.actorId } : {}),
    ...(f.outcome ? { outcome: f.outcome } : {}),
    ...(f.q ? { OR: [{ action: { contains: f.q, mode: "insensitive" } }, { entityId: f.q }] } : {}),
    ...(f.from || f.to
      ? {
          at: {
            ...(f.from ? { gte: new Date(`${f.from}T00:00:00+05:30`) } : {}),
            ...(f.to ? { lt: new Date(new Date(`${f.to}T00:00:00+05:30`).getTime() + 86400_000) } : {}),
          },
        }
      : {}),
  };
}

export async function listAudit(actor: Actor, raw: AuditFilter) {
  const ctx = { action: "audit.view", entityType: "AuditLog" };
  const user = await requireHuman(actor, ctx);
  await requireArea(actor, "admin", "limited", ctx);
  const f = auditFilterSchema.parse(raw);
  const where = whereFor(user, f);
  const [rows, total, entityTypes] = await Promise.all([
    prisma.auditLog.findMany({
      where,
      orderBy: { seq: "desc" },
      skip: (f.page - 1) * AUDIT_PAGE_SIZE,
      take: AUDIT_PAGE_SIZE,
    }),
    prisma.auditLog.count({ where }),
    prisma.auditLog.findMany({
      distinct: ["entityType"],
      select: { entityType: true },
      orderBy: { entityType: "asc" },
    }),
  ]);
  const actorIds = [...new Set(rows.map((r) => r.actorId).filter((x): x is string => !!x))];
  const actors = await prisma.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, name: true } });
  const names = new Map(actors.map((a) => [a.id, a.name]));
  return {
    rows: rows.map((r) => ({
      ...r,
      seq: r.seq.toString(),
      actorName: r.actorId ? (names.get(r.actorId) ?? "Unknown user") : "System",
    })),
    total,
    page: f.page,
    pageSize: AUDIT_PAGE_SIZE,
    entityTypes: entityTypes.map((e) => e.entityType),
  };
}

/** Guard for every export of sensitive data (SEC-S5): human + step-up + audit entry. */
export async function requireSensitiveExport(
  actor: Actor,
  what: { entityType: string; description: string; rowCount: number; sensitivity?: "normal" | "hr" },
  now: Date = new Date(),
): Promise<UserActor> {
  const user = await requireHuman(actor, { action: "export", entityType: what.entityType });
  requireStepUp(user, now);
  await writeAudit(prisma, {
    actor,
    action: "export",
    entityType: what.entityType,
    sensitivity: what.sensitivity ?? "normal",
    meta: { description: what.description, rows: what.rowCount },
  });
  return user;
}

function csvCell(v: unknown): string {
  const s = v === null || v === undefined ? "" : typeof v === "string" ? v : JSON.stringify(v);
  // Neutralise spreadsheet formula injection.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export async function exportAuditCsv(actor: Actor, raw: AuditFilter, now: Date = new Date()): Promise<string> {
  const ctx = { action: "audit.export", entityType: "AuditLog" };
  const user = await requireHuman(actor, ctx);
  await requireArea(actor, "admin", "limited", ctx);
  const f = auditFilterSchema.parse(raw);
  const where = whereFor(user, f);
  const rows = await prisma.auditLog.findMany({ where, orderBy: { seq: "asc" }, take: AUDIT_EXPORT_LIMIT });
  await requireSensitiveExport(
    actor,
    { entityType: "AuditLog", description: "audit log CSV", rowCount: rows.length },
    now,
  );
  const header = ["seq", "at", "actorId", "action", "entityType", "entityId", "outcome", "sensitivity", "ip", "diff"];
  const lines = rows.map((r) =>
    [
      r.seq.toString(),
      r.at.toISOString(),
      r.actorId,
      r.action,
      r.entityType,
      r.entityId,
      r.outcome,
      r.sensitivity,
      r.ip,
      r.diff,
    ]
      .map(csvCell)
      .join(","),
  );
  return [header.join(","), ...lines].join("\r\n");
}
