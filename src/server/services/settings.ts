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
import { splitAddsUp } from "@/lib/command";
import { KEY, POLICY, TAG } from "@/server/cache/keys";
import { cached } from "@/server/cache/memory";
import { ensureCacheSync, signalConfigChanged } from "@/server/cache/signals";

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
  /** CRM-10: new leads auto-assigned round-robin among Sales, or by source. */
  "crm.assignment": z.object({
    mode: z.enum(["round_robin", "by_source"]),
    /** source key → user id (by_source); unmapped sources fall back to round-robin. */
    bySource: z.record(z.string(), z.string()).default({}),
  }),
  /** CRM-07 speed standards (working days) and CRM-09 discount threshold. */
  "crm.rules": z.object({
    leadFirstContactWorkingDays: z.number().min(0.5).max(10),
    leadEscalateAfterWorkingHours: z.number().min(1).max(40),
    proposalFollowUpWorkingDays: z.number().min(1).max(20),
    proposalEscalateAfterWorkingDays: z.number().min(1).max(20),
    discountApprovalPct: z.number().min(0).max(100),
    defaultProposalValidityDays: z.number().int().min(1).max(365),
  }),
  /** C-5: Sales sees a read-only payment badge on their own deals (configurable off). */
  "finance.salesPaymentBadge": z.object({ enabled: z.boolean() }),
  /** FIN-04: the first payment reminder may be emailed automatically only when enabled. */
  "finance.reminders": z.object({ autoSendFirstReminder: z.boolean() }),
  /** FIN-03: default payment terms and the payment instructions printed on every invoice. */
  "finance.invoicing": z.object({
    defaultDueDays: z.number().int().min(0).max(180),
    paymentInstructions: z.string().max(1000),
  }),
  /** FIN-10: expected receipts = outstanding × collection probability by how late the invoice is (%). */
  "finance.collection": z.object({
    notDue: z.number().min(0).max(100),
    late1to30: z.number().min(0).max(100),
    late31to60: z.number().min(0).max(100),
    late61to90: z.number().min(0).max(100),
    lateOver90: z.number().min(0).max(100),
  }),
  /** HR-07: statutory rates (Sri Lanka) — placeholders until validated with the accountant. */
  "hr.statutory": z.object({
    epfEmployeePct: z.number().min(0).max(50),
    epfEmployerPct: z.number().min(0).max(50),
    etfPct: z.number().min(0).max(50),
    verifiedWithAccountant: z.boolean(),
  }),
  /** HR-07: the day of the month salaries are paid (moved to the previous working day). */
  "hr.payroll": z.object({
    payDay: z.number().int().min(1).max(28),
    lateAfterMinutes: z.number().int().min(0).max(240),
  }),
  /** ADP-04: the date week 1 of the 16-week rollout started. */
  "adoption.rollout": z.object({ startDate: z.string().regex(/^(\d{4}-\d{2}-\d{2})?$/) }),
  /** Ch.10 system-health targets — calibrate after the first 90 days. */
  "health.targets": z.object({
    openOppsComplete: z.number().min(0).max(100),
    leadsContacted: z.number().min(0).max(100),
    renewalsOnTime: z.number().min(0).max(100),
    expensesComplete: z.number().min(0).max(100),
    overdueTasks7d: z.number().min(0).max(10000),
  }),
  /** AUT-E5: the global automation kill switch (Owner). */
  "automation.global": z.object({ enabled: z.boolean() }),
  /** OPS-08 support SLAs in working hours by priority. */
  "ops.slaHours": z.object({
    urgent: z.number().min(1),
    high: z.number().min(1),
    normal: z.number().min(1),
    low: z.number().min(1),
  }),
  /**
   * E-67: suggested commission as a share of sales value, and the LKR amount above which the CEO approves too (0 = every entry).
   * E-77: the management team's overriding (OR) commission, suggested as a share of all sales; stored values from before it read as 0.
   */
  "finance.staffPay": z.object({
    commissionPct: z.number().min(0).max(100),
    managementOrPct: z.number().min(0).max(100).default(0),
    /** E-81: the operation team's commission, shared equally; stored values from before it read as 0. */
    operationPct: z.number().min(0).max(100).default(0),
    approvalLimit: z.number().min(0).max(1_000_000_000),
  }),
  /** E-77: where a month's sales go — Company / Sales / Expenses, then the Sales share by team. Each group adds up to 100, or is all 0 (not set). */
  "finance.salesSplit": z
    .object({
      companyPct: z.number().min(0).max(100),
      salesPct: z.number().min(0).max(100),
      expensesPct: z.number().min(0).max(100),
      salesTeamPct: z.number().min(0).max(100),
      managementPct: z.number().min(0).max(100),
      operationPct: z.number().min(0).max(100),
      partnerPct: z.number().min(0).max(100),
    })
    .superRefine((v, ctx) => {
      const groups = [
        {
          first: "companyPct",
          parts: [v.companyPct, v.salesPct, v.expensesPct],
          message: "Company, Sales and Expenses must add up to 100 % (or all be 0).",
        },
        {
          first: "salesTeamPct",
          parts: [v.salesTeamPct, v.managementPct, v.operationPct, v.partnerPct],
          message: "The four teams must add up to 100 % (or all be 0).",
        },
      ];
      for (const g of groups)
        if (!splitAddsUp(g.parts)) ctx.addIssue({ code: "custom", path: [g.first], message: g.message });
    }),
  /** v1.1 16D: the month the financial year starts — year to date and the running total reset there. */
  "command.dashboard": z.object({ financialYearStartMonth: z.number().int().min(1).max(12) }),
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
  "crm.assignment": { mode: "round_robin", bySource: {} },
  "crm.rules": {
    leadFirstContactWorkingDays: 1,
    leadEscalateAfterWorkingHours: 4,
    proposalFollowUpWorkingDays: 3,
    proposalEscalateAfterWorkingDays: 2,
    discountApprovalPct: 10,
    defaultProposalValidityDays: 30,
  },
  "finance.salesPaymentBadge": { enabled: true },
  "finance.reminders": { autoSendFirstReminder: false },
  "finance.invoicing": { defaultDueDays: 14, paymentInstructions: "" },
  "finance.collection": { notDue: 90, late1to30: 70, late31to60: 50, late61to90: 30, lateOver90: 10 },
  "automation.global": { enabled: true },
  "adoption.rollout": { startDate: "" },
  "health.targets": {
    openOppsComplete: 100,
    leadsContacted: 90,
    renewalsOnTime: 100,
    expensesComplete: 100,
    overdueTasks7d: 0,
  },
  "hr.statutory": { epfEmployeePct: 8, epfEmployerPct: 12, etfPct: 3, verifiedWithAccountant: false },
  "hr.payroll": { payDay: 25, lateAfterMinutes: 15 },
  // urgent 4 working hours · high 1 working day · normal 3 · low 5 (9-hour days).
  "ops.slaHours": { urgent: 4, high: 9, normal: 27, low: 45 },
  "command.dashboard": { financialYearStartMonth: 1 },
  "finance.staffPay": { commissionPct: 0, managementOrPct: 0, operationPct: 0, approvalLimit: 0 },
  // None preset (E-77): the owner sets the split; until then the Finance tab shows actual figures only.
  "finance.salesSplit": {
    companyPct: 0,
    salesPct: 0,
    expensesPct: 0,
    salesTeamPct: 0,
    managementPct: 0,
    operationPct: 0,
    partnerPct: 0,
  },
};

/** Who may change each key. Owner-only keys affect money routing or document numbers. */
const OWNER_ONLY: ReadonlySet<SettingKey> = new Set([
  "approvals.timing",
  "numbering.prefixes",
  "crm.rules",
  "finance.salesPaymentBadge",
  "finance.reminders",
  "finance.invoicing",
  "finance.collection",
  "automation.global",
  "hr.statutory",
  "health.targets",
  "command.dashboard",
  "finance.staffPay",
  "finance.salesSplit",
]);

export const SETTING_LABELS: Record<SettingKey, string> = {
  "calendar.workingWeek": "Working week",
  "calendar.dueDateShift": "Due dates on holidays",
  "approvals.timing": "Approval reminders and escalation",
  "notifications.digest": "Daily digest",
  "numbering.prefixes": "Document number prefixes",
  "crm.assignment": "Lead assignment",
  "crm.rules": "Sales speed standards and discount approval",
  "finance.salesPaymentBadge": "Payment badge for Sales",
  "finance.reminders": "Invoice reminder emails",
  "finance.invoicing": "Invoice terms and payment instructions",
  "finance.collection": "Collection probability (cash-flow forecast)",
  "automation.global": "Automations (global switch)",
  "adoption.rollout": "Rollout start date",
  "health.targets": "System-health targets",
  "hr.statutory": "EPF / ETF rates (verify with the accountant)",
  "hr.payroll": "Pay day and lateness",
  "ops.slaHours": "Support SLAs",
  "command.dashboard": "Command Centre financial year",
  "finance.staffPay": "Commission and pay approval",
  "finance.salesSplit": "Where sales go (Finance split)",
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

/**
 * A setting's value. On the shared client it is cache-first (E-51) — settings are read on almost
 * every request and change rarely; inside a transaction it is read from the database.
 * `readSetting` (with its version, for editing) always reads the database.
 */
export async function getSetting<K extends SettingKey>(db: Db, key: K): Promise<SettingValue<K>> {
  if (db !== prisma) return (await readSetting(db, key)).value;
  ensureCacheSync();
  return cached(KEY.setting(key), POLICY.setting, async () => (await readSetting(prisma, key)).value);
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
  if (key === "crm.assignment") {
    // CRM-10: a source can only be routed to an active Sales person (or an Owner).
    const ids = [...new Set(Object.values((value as SettingValue<"crm.assignment">).bySource))];
    const ok = await prisma.user.count({
      where: { id: { in: ids }, status: "active", roles: { some: { role: { key: { in: ["sales", "owner"] } } } } },
    });
    if (ok !== ids.length)
      throw new ValidationError("Leads can only be assigned to active Sales users or an Owner.", {
        bySource: "Invalid user",
      });
  }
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
    // The working week feeds the calendar too.
    await signalConfigChanged(tx, [TAG.settings, TAG.calendar]);
    return value;
  });
}
