/**
 * Settings (1.4, 5.4, 5.5, 5.6, 5.7). Each key has a Zod schema and a
 * default; a stored value that no longer parses falls back to the default
 * (and is reported on the settings page), so a bad row can never break
 * date maths or approvals routing.
 */
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma, type Db } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { emitEvent } from "@/server/events/outbox";
import { ConflictError, ValidationError } from "@/server/errors";
import { requireArea, requireOwner } from "@/server/policies/access";
import type { Actor } from "@/server/policies/actor";
import { SEQUENCE_KEYS, isValidPrefix, type SequenceKey } from "@/lib/numbering";

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:mm (24-hour)");

export const SETTING_SCHEMAS = {
  /** D-04 working week. */
  "calendar.workingWeek": z
    .object({
      workDays: z.array(z.number().int().min(1).max(7)).min(1, "Pick at least one working day"),
      dayStart: hhmm,
      dayEnd: hhmm,
      saturdayHalfDay: z.boolean(),
      saturdayEnd: hhmm,
    })
    .refine((v) => v.dayEnd > v.dayStart, { message: "The day must end after it starts", path: ["dayEnd"] })
    .refine((v) => !v.saturdayHalfDay || v.saturdayEnd > v.dayStart, {
      message: "Saturday must end after the day starts",
      path: ["saturdayEnd"],
    })
    .refine((v) => !(v.saturdayHalfDay && v.workDays.includes(6)), {
      message: "Saturday is either a full working day or a half-day, not both",
      path: ["saturdayHalfDay"],
    }),
  /** 5.4: due dates on a non-working day shift — payments earlier, tasks later. */
  "calendar.dueDateShift": z.object({
    payment: z.enum(["previous", "next"]),
    task: z.enum(["previous", "next"]),
  }),
  /** 5.6: pending > 2 working days → reminder; > 5 → escalate to Owner. */
  "approvals.timing": z
    .object({
      reminderAfterWorkingDays: z.number().min(0.5).max(30),
      escalateAfterWorkingDays: z.number().min(1).max(60),
    })
    .refine((v) => v.escalateAfterWorkingDays > v.reminderAfterWorkingDays, {
      message: "Escalation must come after the reminder",
      path: ["escalateAfterWorkingDays"],
    }),
  /** 5.7: daily digest at 07:30 Asia/Colombo. */
  "notifications.digest": z.object({ enabled: z.boolean(), time: hhmm }),
  /** 5.5: configurable prefixes; numbers reset every 1 January. */
  "numbering.prefixes": z.record(z.string(), z.string()).superRefine((v, ctx) => {
    for (const key of SEQUENCE_KEYS) {
      const p = v[key];
      if (!p || !isValidPrefix(p)) {
        ctx.addIssue({ code: "custom", message: `${key}: 2–10 capitals/digits, starting with a letter`, path: [key] });
      }
    }
    const values = SEQUENCE_KEYS.map((k) => v[k]);
    if (new Set(values).size !== values.length) ctx.addIssue({ code: "custom", message: "Prefixes must be unique" });
  }),
} as const;

export type SettingKey = keyof typeof SETTING_SCHEMAS;
export type SettingValue<K extends SettingKey> = z.infer<(typeof SETTING_SCHEMAS)[K]>;

export const SETTING_DEFAULTS: { [K in SettingKey]: SettingValue<K> } = {
  "calendar.workingWeek": {
    workDays: [1, 2, 3, 4, 5],
    dayStart: "08:30",
    dayEnd: "17:30",
    saturdayHalfDay: false,
    saturdayEnd: "13:00",
  },
  "calendar.dueDateShift": { payment: "previous", task: "next" },
  "approvals.timing": { reminderAfterWorkingDays: 2, escalateAfterWorkingDays: 5 },
  "notifications.digest": { enabled: true, time: "07:30" },
  "numbering.prefixes": Object.fromEntries(SEQUENCE_KEYS.map((k) => [k, k])) as Record<SequenceKey, string>,
};

/** Who may change each key. Owner-only keys affect money routing or document numbers. */
const OWNER_ONLY: ReadonlySet<SettingKey> = new Set(["approvals.timing", "numbering.prefixes"]);

export const SETTING_LABELS: Record<SettingKey, string> = {
  "calendar.workingWeek": "Working week",
  "calendar.dueDateShift": "Due dates on holidays",
  "approvals.timing": "Approval reminders and escalation",
  "notifications.digest": "Daily digest",
  "numbering.prefixes": "Document number prefixes",
};

export interface LoadedSetting<K extends SettingKey> {
  key: K;
  value: SettingValue<K>;
  version: number;
  /** The stored value did not validate; the default is in use. */
  invalid: boolean;
  isDefault: boolean;
}

/** Internal read — no policy check (settings drive date maths for every module). */
export async function readSetting<K extends SettingKey>(db: Db, key: K): Promise<LoadedSetting<K>> {
  const row = await db.setting.findUnique({ where: { key } });
  if (!row) return { key, value: SETTING_DEFAULTS[key], version: 0, invalid: false, isDefault: true };
  const parsed = SETTING_SCHEMAS[key].safeParse(row.value);
  if (!parsed.success)
    return { key, value: SETTING_DEFAULTS[key], version: row.version, invalid: true, isDefault: false };
  return { key, value: parsed.data as SettingValue<K>, version: row.version, invalid: false, isDefault: false };
}

export async function getSetting<K extends SettingKey>(db: Db, key: K): Promise<SettingValue<K>> {
  return (await readSetting(db, key)).value;
}

/** Settings page view (admin area). */
export async function listSettings(actor: Actor) {
  await requireArea(actor, "admin", "limited", { action: "settings.view", entityType: "Setting" });
  const keys = Object.keys(SETTING_SCHEMAS) as SettingKey[];
  return Promise.all(keys.map((k) => readSetting(prisma, k)));
}

export function canEditSetting(actor: Actor, key: SettingKey): boolean {
  if (actor.kind !== "user") return false;
  if (OWNER_ONLY.has(key)) return actor.isOwner;
  return actor.access.admin !== "none";
}

/**
 * Update one setting with optimistic locking (3.3). `expectedVersion` is the
 * version the user loaded (0 = never stored).
 */
export async function updateSetting<K extends SettingKey>(
  actor: Actor,
  key: K,
  input: unknown,
  expectedVersion: number,
): Promise<SettingValue<K>> {
  const ctx = { action: "settings.update", entityType: "Setting", entityId: key };
  if (OWNER_ONLY.has(key)) await requireOwner(actor, ctx);
  else await requireArea(actor, "admin", "limited", ctx);

  const parsed = SETTING_SCHEMAS[key].safeParse(input);
  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of parsed.error.issues) fieldErrors[issue.path.join(".") || "_"] = issue.message;
    throw new ValidationError(parsed.error.issues[0]?.message ?? "Invalid setting", fieldErrors);
  }
  const value = parsed.data as SettingValue<K>;
  const json = value as unknown as Prisma.InputJsonValue;
  const userId = actor.kind === "user" ? actor.userId : null;

  return prisma.$transaction(async (tx) => {
    const before = await tx.setting.findUnique({ where: { key } });
    if ((before?.version ?? 0) !== expectedVersion) throw new ConflictError();
    if (before) {
      const res = await tx.setting.updateMany({
        where: { key, version: expectedVersion },
        data: { value: json, updatedById: userId, version: { increment: 1 } },
      });
      if (res.count === 0) throw new ConflictError();
    } else {
      try {
        await tx.setting.create({ data: { key, value: json, updatedById: userId } });
      } catch (e) {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw new ConflictError();
        throw e;
      }
    }
    await writeAudit(tx, {
      actor,
      action: "settings.update",
      entityType: "Setting",
      entityId: key,
      before: before?.value ?? SETTING_DEFAULTS[key],
      after: value,
    });
    await emitEvent(tx, { type: "settings.changed", entityType: "Setting", entityId: key, actor, payload: { key } });
    return value;
  });
}
