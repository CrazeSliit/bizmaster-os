/**
 * Audit logger (BUILD_PROMPT 5.8). Writes are append-only — the AuditLog table
 * has a trigger that rejects UPDATE/DELETE/TRUNCATE. Sensitive fields are
 * masked before they are written, so the audit trail never leaks secrets.
 *
 * Call inside the same transaction as the mutation (rule 17.5).
 */
import { Prisma } from "@prisma/client";
import { signalDataChanged } from "@/server/cache/signals";
import type { Db } from "@/server/db";
import type { Actor } from "@/server/policies/actor";

export const MASK = "•••";

/** Keys whose values never reach the audit log (5.8 "sensitive fields masked"). */
const SENSITIVE_KEY = /pass(word)?|secret|token|codehash|backup|nic|dob|dateofbirth|bank|salary|compensation|totp/i;

/** Make a value JSON-safe and mask sensitive keys, recursively. */
export function sanitize(value: unknown, depth = 0): Prisma.InputJsonValue | null {
  if (value === null || value === undefined) return null;
  if (depth > 8) return "[depth limit]";
  if (value instanceof Date) return value.toISOString();
  if (Prisma.Decimal.isDecimal(value)) return (value as Prisma.Decimal).toString();
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) return value.map((v) => sanitize(v, depth + 1));
  if (typeof value === "object") {
    const out: Record<string, Prisma.InputJsonValue | null> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SENSITIVE_KEY.test(k) ? (v === null || v === undefined ? null : MASK) : sanitize(v, depth + 1);
    }
    return out;
  }
  return String(value);
}

/** Only the fields that changed, before and after. */
export function changedFields(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): { before: Record<string, unknown>; after: Record<string, unknown> } {
  const b: Record<string, unknown> = {};
  const a: Record<string, unknown> = {};
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (key === "updatedAt" || key === "version") continue;
    const bv = JSON.stringify(sanitize(before[key]));
    const av = JSON.stringify(sanitize(after[key]));
    if (bv !== av) {
      b[key] = before[key];
      a[key] = after[key];
    }
  }
  return { before: b, after: a };
}

export interface AuditEntry {
  actor: Actor | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  outcome?: "success" | "denied";
  /** "hr" = HR / payroll — Owner-only visibility (5.8). */
  sensitivity?: "normal" | "hr";
  before?: unknown;
  after?: unknown;
  meta?: unknown;
  /** Overrides for events without a signed-in actor (e.g. failed logins). */
  ip?: string | null;
  userAgent?: string | null;
}

export async function writeAudit(db: Db, entry: AuditEntry): Promise<void> {
  const actor = entry.actor;
  const user = actor?.kind === "user" ? actor : null;
  const diff: Record<string, unknown> = {};
  if (entry.before !== undefined) diff.before = entry.before;
  if (entry.after !== undefined) diff.after = entry.after;
  if (entry.meta !== undefined) diff.meta = entry.meta;
  if (actor?.kind === "system") diff.system = actor.job;

  await db.auditLog.create({
    data: {
      actorId: user?.userId ?? null,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId ?? null,
      outcome: entry.outcome ?? "success",
      sensitivity: entry.sensitivity ?? "normal",
      diff: Object.keys(diff).length ? (sanitize(diff) as Prisma.InputJsonValue) : Prisma.JsonNull,
      ip: entry.ip ?? user?.ip ?? null,
      userAgent: entry.userAgent ?? user?.userAgent ?? null,
    },
  });
  // Every successful mutation is audited (rule 5), so this is where cached aggregates learn that
  // data changed — in this process now, in the others when the transaction commits (E-51).
  if ((entry.outcome ?? "success") === "success") await signalDataChanged(db);
}
