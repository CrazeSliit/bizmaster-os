/**
 * Renewals register (Ch.06, REN-01..09, SOR-5).
 *
 *  • REN-01 reminder offsets per kind; REN-02 workflow 90 review → 60 budget → 30 prepare → 7 urgent → due → paid
 *  • REN-03 protect critical assets: company account (warning + transfer task), 2FA / credential holder, vault ref (C-6)
 *  • REN-04 quarterly subscription audit; REN-08 views; REN-09 bulk domain wizard (drafts, P-6)
 *  • P-2: a live renewal always has owner · next action · due date (DB check constraint too)
 *  • P-4: marking paid is human-only, Finance/Owner, with receipt + 2FA step-up
 */
import { Prisma, type BillingCycle, type RenewalItem, type RenewalKind, type RenewalStatus } from "@prisma/client";
import { z } from "zod";
import { prisma, type Tx } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { emitEvent } from "@/server/events/outbox";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { requireArea, requireHuman, requireStepUp } from "@/server/policies/access";
import { systemActor, type Actor, type UserActor } from "@/server/policies/actor";
import { requestApproval } from "@/server/services/approvals";
import { loadCalendar } from "@/server/services/calendar";
import { saveUpload } from "@/server/services/files";
import { notify } from "@/server/services/notifications";
import { allocateNumber } from "@/server/services/numbering";
import { closeTasksFor, createSystemTask, endOfDay } from "@/server/services/tasks";
import { onRenewalPaid } from "@/server/services/renewal-hooks";
import { BASE_CURRENCY, TIME_ZONE } from "@/config/brand";
import { dec, isCurrencyCode, toBase } from "@/lib/money";
import { addDaysToKey, seekWorkingDay, toDateKey, type WorkCalendar } from "@/lib/workdays";

export const RENEWAL_KINDS = [
  "domain",
  "hosting",
  "software_saas",
  "contract",
  "licence",
  "warranty",
  "email",
  "ai_service",
  "other",
] as const satisfies readonly RenewalKind[];

export const KIND_LABELS: Record<RenewalKind, string> = {
  domain: "Domain",
  hosting: "Hosting",
  software_saas: "Software / SaaS",
  contract: "Contract",
  licence: "Licence",
  warranty: "Warranty",
  email: "Email",
  ai_service: "AI service",
  other: "Other",
};

/** REN-01 reminder offsets (days before the renewal date). */
export const DEFAULT_OFFSETS: Record<RenewalKind, number[]> = {
  domain: [90, 60, 30, 7],
  hosting: [90, 60, 30, 7],
  software_saas: [30, 7],
  contract: [90, 60, 30],
  licence: [60, 30, 7],
  warranty: [60, 30, 7],
  email: [30, 7],
  ai_service: [30, 7],
  other: [30, 7],
};

export const CYCLES = ["monthly", "quarterly", "annual", "multi_year"] as const satisfies readonly BillingCycle[];
export const LIVE: RenewalStatus[] = ["active", "reviewing", "budget_confirmed", "payment_prepared", "due", "lapsed"];

export type Stage = "review" | "budget" | "prepare" | "urgent";

/** REN-02: what each reminder asks for, by how far ahead it fires. */
export function stageForOffset(offset: number): Stage {
  if (offset >= 90) return "review";
  if (offset >= 60) return "budget";
  if (offset >= 30) return "prepare";
  return "urgent";
}

export function stageAction(stage: Stage, item: Pick<RenewalItem, "name" | "autoRenew">, dueKey: string): string {
  switch (stage) {
    case "review":
      return `Review need and price: ${item.name}`;
    case "budget":
      return `Confirm budget: ${item.name}`;
    case "prepare":
      return `Prepare payment: ${item.name} (due ${dueKey})`;
    case "urgent":
      return item.autoRenew
        ? `Confirm card/balance for auto-renew: ${item.name} (${dueKey})`
        : `Urgent — pay before ${dueKey}: ${item.name}`;
  }
}

/** Next renewal date after a payment (REN-S4). */
export function addCycle(dateKey: string, cycle: BillingCycle, cycleMonths?: number | null): string {
  const months = { monthly: 1, quarterly: 3, annual: 12, multi_year: cycleMonths ?? 24 }[cycle];
  const [y, m, d] = dateKey.split("-").map(Number);
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, lastDay));
  return target.toISOString().slice(0, 10);
}

/** The day a reminder fires: offset days before, moved to the previous working day (5.4). */
export function reminderDate(dueKey: string, offset: number, cal: WorkCalendar): string {
  return seekWorkingDay(addDaysToKey(dueKey, -offset), cal, -1);
}

const keyOf = (d: Date) => d.toISOString().slice(0, 10);
const asDate = (key: string) => new Date(`${key}T00:00:00Z`);

/** P-2 plan: what the owner should do next and by when, given today. */
export function planNextAction(
  item: Pick<RenewalItem, "name" | "autoRenew" | "reminderOffsets" | "renewalDate">,
  todayKey: string,
  cal: WorkCalendar,
): { nextAction: string; nextActionDueAt: Date; stage: Stage | null } {
  const dueKey = keyOf(item.renewalDate);
  const offsets = [...item.reminderOffsets].sort((a, b) => b - a);
  const payBy = seekWorkingDay(dueKey, cal, -1);
  if (!offsets.length) {
    return { nextAction: stageAction("urgent", item, dueKey), nextActionDueAt: endOfDay(payBy, cal), stage: null };
  }
  // The most recent stage whose reminder date has arrived.
  const reachedIdx = offsets.findLastIndex((o) => reminderDate(dueKey, o, cal) <= todayKey);
  if (reachedIdx === -1) {
    const first = offsets[0];
    const fires = reminderDate(dueKey, first, cal);
    return {
      nextAction: stageAction(stageForOffset(first), item, dueKey),
      nextActionDueAt: endOfDay(fires, cal),
      stage: null,
    };
  }
  const stage = stageForOffset(offsets[reachedIdx]);
  const nextOffset = offsets[reachedIdx + 1];
  const deadline = nextOffset !== undefined ? reminderDate(dueKey, nextOffset, cal) : payBy;
  return { nextAction: stageAction(stage, item, dueKey), nextActionDueAt: endOfDay(deadline, cal), stage };
}

// ─── Access ──────────────────────────────────────────────────────────────────

const ENTITY = "RenewalItem";

function canRecordPayment(user: UserActor): boolean {
  return user.isOwner || user.roleKeys.includes("finance");
}

// ─── Input ───────────────────────────────────────────────────────────────────

const dateKey = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const money = z.string().regex(/^\d+(\.\d{1,2})?$/, "Use a plain amount, e.g. 4500 or 4500.00");

export const renewalInput = z
  .object({
    kind: z.enum(RENEWAL_KINDS),
    name: z.string().trim().min(2, "Name it (e.g. bizmastersolutions.lk)").max(200),
    provider: z.string().trim().min(2, "Who provides it?").max(120),
    plan: z.string().trim().max(120).optional(),
    ownerId: z.string().min(1).optional(),
    credentialHolderUserId: z.string().min(1).optional(),
    twoFactorHolderUserId: z.string().min(1).optional(),
    vaultReference: z.string().trim().max(200).optional(),
    ownership: z.enum(["company", "client_billable"]).default("company"),
    clientCompanyId: z.string().optional(),
    cost: money,
    currency: z.string().default(BASE_CURRENCY),
    fxRate: z
      .string()
      .regex(/^\d+(\.\d{1,6})?$/)
      .optional(),
    billingCycle: z.enum(CYCLES),
    cycleMonths: z.number().int().min(12).max(120).optional(),
    seats: z.number().int().min(1).max(100_000).optional(),
    startDate: dateKey.optional(),
    renewalDate: dateKey,
    autoRenew: z.boolean().default(false),
    reminderOffsets: z.array(z.number().int().min(1).max(365)).max(8).optional(),
    registeredToCompanyAccount: z.boolean().default(true),
    businessUnitId: z.string().optional(),
    notes: z.string().trim().max(2000).optional(),
  })
  .refine((v) => isCurrencyCode(v.currency), { message: "Use a 3-letter currency code", path: ["currency"] })
  .refine((v) => v.currency === BASE_CURRENCY || !!v.fxRate, {
    message: "A foreign currency needs an exchange rate",
    path: ["fxRate"],
  })
  .refine((v) => v.billingCycle !== "multi_year" || !!v.cycleMonths, {
    message: "Multi-year needs the number of months",
    path: ["cycleMonths"],
  })
  .refine((v) => !v.vaultReference || !/(pass(word)?|pwd)\s*[:=]/i.test(v.vaultReference), {
    message: "Store the vault entry name or URL, never the password itself (C-6)",
    path: ["vaultReference"],
  });
export type RenewalInput = z.input<typeof renewalInput>;

function parse(raw: unknown) {
  const parsed = renewalInput.safeParse(raw);
  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const i of parsed.error.issues) fieldErrors[i.path.join(".") || "_"] = i.message;
    throw new ValidationError(parsed.error.issues[0]?.message ?? "Invalid renewal", fieldErrors);
  }
  return parsed.data;
}

async function assertActiveUsers(ids: (string | undefined)[]) {
  const wanted = [...new Set(ids.filter((x): x is string => !!x))];
  if (!wanted.length) return;
  const n = await prisma.user.count({ where: { id: { in: wanted }, status: "active" } });
  if (n !== wanted.length) throw new ValidationError("Owner, credential holder and 2FA holder must be active users.");
}

function dataFrom(input: ReturnType<typeof parse>) {
  return {
    kind: input.kind,
    name: input.name,
    provider: input.provider,
    plan: input.plan || null,
    ownerId: input.ownerId ?? null,
    credentialHolderUserId: input.credentialHolderUserId ?? null,
    twoFactorHolderUserId: input.twoFactorHolderUserId ?? null,
    vaultReference: input.vaultReference || null,
    ownership: input.ownership,
    clientCompanyId: input.ownership === "client_billable" ? (input.clientCompanyId ?? null) : null,
    cost: dec(input.cost),
    currency: input.currency,
    fxRate: dec(input.currency === BASE_CURRENCY ? "1" : input.fxRate!),
    billingCycle: input.billingCycle,
    cycleMonths: input.billingCycle === "multi_year" ? (input.cycleMonths ?? null) : null,
    seats: input.seats ?? null,
    startDate: input.startDate ? asDate(input.startDate) : null,
    renewalDate: asDate(input.renewalDate),
    autoRenew: input.autoRenew,
    reminderOffsets: [...new Set(input.reminderOffsets ?? DEFAULT_OFFSETS[input.kind])].sort((a, b) => b - a),
    registeredToCompanyAccount: input.registeredToCompanyAccount,
    businessUnitId: input.businessUnitId || null,
    notes: input.notes || null,
  };
}

/** REN-S8: personal-account registration → task to transfer it (once per item). */
async function transferTaskIfPersonal(tx: Tx, item: RenewalItem, cal: WorkCalendar, todayKey: string) {
  if (item.registeredToCompanyAccount || !item.ownerId) return;
  await createSystemTask(tx, {
    sourceKey: `renewal:${item.id}:transfer`,
    source: "renewal",
    title: `Transfer to a company account: ${item.name}`,
    notes: "REN-03: critical assets must be registered under a company-owned account, never a personal one.",
    ownerId: item.ownerId,
    dueAt: endOfDay(seekWorkingDay(addDaysToKey(todayKey, 7), cal, 1), cal),
    priority: "high",
    relatedEntityType: ENTITY,
    relatedEntityId: item.id,
    link: `/renewals/${item.id}`,
  });
}

// ─── Commands ────────────────────────────────────────────────────────────────

export async function createRenewal(actor: Actor, raw: RenewalInput, now: Date = new Date()) {
  const ctx = { action: "renewal.create", entityType: ENTITY };
  const user = await requireHuman(actor, ctx);
  await requireArea(actor, "renewals", "full", ctx);
  const input = parse(raw);
  if (!input.ownerId) throw new ValidationError("Every renewal needs an owner (P-2).", { ownerId: "Choose an owner" });
  await assertActiveUsers([input.ownerId, input.credentialHolderUserId, input.twoFactorHolderUserId]);
  const cal = await loadCalendar();
  const todayKey = toDateKey(now, TIME_ZONE);
  const data = dataFrom(input);
  const plan = planNextAction({ ...data, name: data.name }, todayKey, cal);

  return prisma.$transaction(async (tx) => {
    const item = await tx.renewalItem.create({
      data: {
        ...data,
        number: await allocateNumber(tx, "REN", now),
        status: "active",
        nextAction: plan.nextAction,
        nextActionDueAt: plan.nextActionDueAt,
        createdById: user.userId,
      },
    });
    await transferTaskIfPersonal(tx, item, cal, todayKey);
    await writeAudit(tx, { actor, action: "renewal.create", entityType: ENTITY, entityId: item.id, after: item });
    await emitEvent(tx, {
      type: "renewal.created",
      entityType: ENTITY,
      entityId: item.id,
      actor,
      payload: { name: item.name },
    });
    return item;
  });
}

export async function updateRenewal(
  actor: Actor,
  id: string,
  raw: RenewalInput,
  version: number,
  now: Date = new Date(),
) {
  const ctx = { action: "renewal.update", entityType: ENTITY, entityId: id };
  await requireHuman(actor, ctx);
  await requireArea(actor, "renewals", "full", ctx);
  const input = parse(raw);
  const before = await prisma.renewalItem.findFirst({ where: { id, deletedAt: null } });
  if (!before) throw new NotFoundError("Renewal not found.");
  if (before.status === "cancelled") throw new ValidationError("This renewal is cancelled.");
  if (before.status !== "draft" && !input.ownerId) {
    throw new ValidationError("Every renewal needs an owner (P-2).", { ownerId: "Choose an owner" });
  }
  await assertActiveUsers([input.ownerId, input.credentialHolderUserId, input.twoFactorHolderUserId]);
  const cal = await loadCalendar();
  const todayKey = toDateKey(now, TIME_ZONE);
  const data = dataFrom(input);
  const plan = planNextAction({ ...data }, todayKey, cal);

  return prisma.$transaction(async (tx) => {
    const res = await tx.renewalItem.updateMany({
      where: { id, version },
      data: {
        ...data,
        ...(before.status === "draft" ? {} : { nextAction: plan.nextAction, nextActionDueAt: plan.nextActionDueAt }),
        version: { increment: 1 },
      },
    });
    if (res.count === 0) throw new ConflictError();
    const after = await tx.renewalItem.findUniqueOrThrow({ where: { id } });
    if (before.cost.toString() !== after.cost.toString()) {
      await tx.renewalEvent.create({
        data: {
          renewalId: id,
          cycleDueDate: after.renewalDate,
          stage: "price_change",
          amount: after.cost,
          currency: after.currency,
          note: `${before.currency} ${before.cost} → ${after.currency} ${after.cost}`,
          actorId: actor.kind === "user" ? actor.userId : null,
        },
      });
    }
    await transferTaskIfPersonal(tx, after, cal, todayKey);
    await writeAudit(tx, { actor, action: "renewal.update", entityType: ENTITY, entityId: id, before, after });
    return after;
  });
}

/** REN-09 wizard: paste one domain per line — `name[, YYYY-MM-DD][, provider][, cost]`. Creates drafts (P-6). */
export async function bulkAddDomains(
  actor: Actor,
  text: string,
  defaults: { provider?: string; ownerId?: string; cost?: string } = {},
  now: Date = new Date(),
) {
  const ctx = { action: "renewal.bulk_add", entityType: ENTITY };
  const user = await requireHuman(actor, ctx);
  await requireArea(actor, "renewals", "full", ctx);
  if (defaults.ownerId) await assertActiveUsers([defaults.ownerId]);
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (!lines.length) throw new ValidationError("Paste at least one domain, one per line.");
  if (lines.length > 200) throw new ValidationError("Add at most 200 domains at a time.");
  const errors: { line: number; message: string }[] = [];
  const rows: { name: string; date?: string; provider?: string; cost?: string }[] = [];
  const seen = new Set<string>();
  lines.forEach((line, i) => {
    const [name, date, provider, cost] = line.split(",").map((c) => c.trim());
    const domain = name?.toLowerCase();
    if (!domain || !/^(?=.{3,253}$)([a-z0-9-]+\.)+[a-z]{2,}$/.test(domain)) {
      errors.push({ line: i + 1, message: `"${name}" is not a domain name` });
      return;
    }
    if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) errors.push({ line: i + 1, message: `"${date}" — use YYYY-MM-DD` });
    if (cost && !/^\d+(\.\d{1,2})?$/.test(cost)) errors.push({ line: i + 1, message: `"${cost}" is not an amount` });
    if (seen.has(domain)) errors.push({ line: i + 1, message: `${domain} is listed twice` });
    seen.add(domain);
    rows.push({ name: domain, date, provider, cost });
  });
  const existing = await prisma.renewalItem.findMany({
    where: { kind: "domain", name: { in: [...seen] }, deletedAt: null, status: { not: "cancelled" } },
    select: { name: true },
  });
  for (const e of existing) errors.push({ line: 0, message: `${e.name} is already in the register` });
  if (errors.length) return { created: 0, errors };

  const cal = await loadCalendar();
  const todayKey = toDateKey(now, TIME_ZONE);
  const created = await prisma.$transaction(async (tx) => {
    let n = 0;
    for (const r of rows) {
      const renewalDate = r.date ?? addDaysToKey(todayKey, 365);
      const base = {
        kind: "domain" as const,
        name: r.name,
        provider: r.provider || defaults.provider || "To confirm",
        cost: dec(r.cost || defaults.cost || "0"),
        currency: BASE_CURRENCY,
        fxRate: dec(1),
        billingCycle: "annual" as const,
        renewalDate: asDate(renewalDate),
        reminderOffsets: DEFAULT_OFFSETS.domain,
        autoRenew: false,
        registeredToCompanyAccount: true,
        createdById: user.userId,
      };
      // With an owner and a real date the item can go live; otherwise it waits as a draft.
      const live = !!defaults.ownerId && !!r.date;
      const plan = planNextAction(base, todayKey, cal);
      await tx.renewalItem.create({
        data: {
          ...base,
          number: await allocateNumber(tx, "REN", now),
          status: live ? "active" : "draft",
          ownerId: defaults.ownerId ?? null,
          nextAction: live ? plan.nextAction : "Confirm renewal date, provider, cost and owner",
          nextActionDueAt: live ? plan.nextActionDueAt : null,
          notes: r.date ? null : "Renewal date to confirm (WHOIS / provider panel).",
        },
      });
      n++;
    }
    await writeAudit(tx, { actor, action: "renewal.bulk_add", entityType: ENTITY, meta: { created: n } });
    return n;
  });
  return { created, errors: [] };
}

/** Make a draft live — needs owner + confirmed renewal date (P-2). */
export async function activateRenewal(
  actor: Actor,
  id: string,
  ownerId: string,
  renewalDateKey: string,
  version: number,
  now: Date = new Date(),
) {
  const ctx = { action: "renewal.activate", entityType: ENTITY, entityId: id };
  await requireHuman(actor, ctx);
  await requireArea(actor, "renewals", "full", ctx);
  const item = await prisma.renewalItem.findFirst({ where: { id, deletedAt: null } });
  if (!item) throw new NotFoundError("Renewal not found.");
  if (item.status !== "draft") throw new ValidationError("Only drafts need activating.");
  if (!ownerId) throw new ValidationError("Choose an owner (P-2).", { ownerId: "Required" });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(renewalDateKey))
    throw new ValidationError("Confirm the renewal date.", { renewalDate: "Use YYYY-MM-DD" });
  await assertActiveUsers([ownerId]);
  const cal = await loadCalendar();
  const plan = planNextAction({ ...item, renewalDate: asDate(renewalDateKey) }, toDateKey(now, TIME_ZONE), cal);
  return prisma.$transaction(async (tx) => {
    const res = await tx.renewalItem.updateMany({
      where: { id, version, status: "draft" },
      data: {
        ownerId,
        renewalDate: asDate(renewalDateKey),
        status: "active",
        nextAction: plan.nextAction,
        nextActionDueAt: plan.nextActionDueAt,
        version: { increment: 1 },
      },
    });
    if (res.count === 0) throw new ConflictError();
    await writeAudit(tx, {
      actor,
      action: "renewal.activate",
      entityType: ENTITY,
      entityId: id,
      after: { ownerId, renewalDateKey },
    });
    return tx.renewalItem.findUniqueOrThrow({ where: { id } });
  });
}

async function liveItem(id: string): Promise<RenewalItem> {
  const item = await prisma.renewalItem.findFirst({ where: { id, deletedAt: null } });
  if (!item) throw new NotFoundError("Renewal not found.");
  if (!LIVE.includes(item.status)) throw new ValidationError(`This renewal is ${item.status}.`);
  return item;
}

/** REN-02 90-day review → keep, or cancel with a reason (REN-S5). */
export async function reviewRenewal(
  actor: Actor,
  id: string,
  input: { decision: "keep" | "cancel"; reason?: string; version: number },
  now: Date = new Date(),
) {
  const ctx = { action: "renewal.review", entityType: ENTITY, entityId: id };
  await requireHuman(actor, ctx);
  await requireArea(actor, "renewals", "full", ctx);
  if (input.decision === "cancel") return cancelRenewal(actor, id, input.reason ?? "", input.version, now);
  const item = await liveItem(id);
  return prisma.$transaction(async (tx) => {
    const res = await tx.renewalItem.updateMany({
      where: { id, version: input.version },
      data: { status: "reviewing", version: { increment: 1 } },
    });
    if (res.count === 0) throw new ConflictError();
    await tx.renewalEvent.create({
      data: {
        renewalId: id,
        cycleDueDate: item.renewalDate,
        stage: "review",
        decision: "keep",
        note: input.reason,
        actorId: actor.kind === "user" ? actor.userId : null,
      },
    });
    await writeAudit(tx, {
      actor,
      action: "renewal.review",
      entityType: ENTITY,
      entityId: id,
      after: { decision: "keep" },
    });
    return tx.renewalItem.findUniqueOrThrow({ where: { id } });
  });
}

/** REN-S5: "not needed" → reason required → Cancelled + task to turn off auto-renew / cancel at the provider. */
export async function cancelRenewal(actor: Actor, id: string, reason: string, version: number, now: Date = new Date()) {
  const ctx = { action: "renewal.cancel", entityType: ENTITY, entityId: id };
  const user = await requireHuman(actor, ctx);
  await requireArea(actor, "renewals", "full", ctx);
  if (reason.trim().length < 5) throw new ValidationError("Say why it is no longer needed.", { reason: "Required" });
  const item = await prisma.renewalItem.findFirst({ where: { id, deletedAt: null } });
  if (!item) throw new NotFoundError("Renewal not found.");
  if (item.status === "cancelled") throw new ValidationError("Already cancelled.");
  const cal = await loadCalendar();
  const todayKey = toDateKey(now, TIME_ZONE);
  return prisma.$transaction(async (tx) => {
    const res = await tx.renewalItem.updateMany({
      where: { id, version },
      data: { status: "cancelled", cancelledReason: reason.trim(), cancelledAt: now, version: { increment: 1 } },
    });
    if (res.count === 0) throw new ConflictError();
    await closeTasksFor(tx, ENTITY, id, "cancelled", now);
    await tx.renewalEvent.create({
      data: {
        renewalId: id,
        cycleDueDate: item.renewalDate,
        stage: "cancelled",
        decision: "cancel",
        note: reason.trim(),
        actorId: user.userId,
      },
    });
    await createSystemTask(tx, {
      sourceKey: `renewal:${id}:${keyOf(item.renewalDate)}:cancel`,
      source: "renewal",
      title: `${item.autoRenew ? "Turn off auto-renew" : "Cancel"} at ${item.provider}: ${item.name}`,
      ownerId: item.ownerId ?? user.userId,
      dueAt: endOfDay(seekWorkingDay(addDaysToKey(todayKey, 2), cal, 1), cal),
      priority: "high",
      relatedEntityType: ENTITY,
      relatedEntityId: id,
      link: `/renewals/${id}`,
    });
    await writeAudit(tx, { actor, action: "renewal.cancel", entityType: ENTITY, entityId: id, after: { reason } });
    await emitEvent(tx, {
      type: "renewal.cancelled",
      entityType: ENTITY,
      entityId: id,
      actor,
      payload: { name: item.name },
    });
    return tx.renewalItem.findUniqueOrThrow({ where: { id } });
  });
}

/**
 * REN-02 60-day budget step. A higher price is recorded and — being over the
 * approved cost — goes to the approvals engine before it applies (REN-S6).
 */
export async function confirmBudget(
  actor: Actor,
  id: string,
  input: { newCost?: string; version: number },
  now: Date = new Date(),
) {
  const ctx = { action: "renewal.budget", entityType: ENTITY, entityId: id };
  const user = await requireHuman(actor, ctx);
  await requireArea(actor, "renewals", "limited", ctx);
  const item = await liveItem(id);
  if (item.version !== input.version) throw new ConflictError();
  if (input.newCost?.trim() && !/^\d+(\.\d{1,2})?$/.test(input.newCost.trim())) {
    throw new ValidationError("Enter the new cost as a plain amount.", { newCost: "Invalid" });
  }
  const newCost = input.newCost?.trim() ? dec(input.newCost) : null;
  if (newCost && newCost.lt(0)) throw new ValidationError("The cost can't be negative.");
  const increase = !!newCost && newCost.gt(item.cost);
  if (increase) {
    await requestApproval(
      actor,
      {
        type: "expense_recurring",
        subjectType: ENTITY,
        subjectId: id,
        title: `Price increase: ${item.name}`,
        reason: `Renewal cost rises from ${item.currency} ${item.cost} to ${item.currency} ${newCost!.toFixed(2)}.`,
        amount: newCost!.toFixed(2),
        currency: item.currency,
        fxRate: item.fxRate.toString(),
        withinBudget: false,
        newVendor: false,
      },
      now,
    );
  }
  return prisma.$transaction(async (tx) => {
    const res = await tx.renewalItem.updateMany({
      where: { id, version: input.version },
      data: {
        status: increase ? item.status : "budget_confirmed",
        ...(newCost && !increase ? { cost: newCost } : {}),
        version: { increment: 1 },
      },
    });
    if (res.count === 0) throw new ConflictError();
    await tx.renewalEvent.create({
      data: {
        renewalId: id,
        cycleDueDate: item.renewalDate,
        stage: increase ? "price_change" : "budget",
        decision: increase ? "approval_requested" : "confirmed",
        amount: newCost ?? item.cost,
        currency: item.currency,
        actorId: user.userId,
      },
    });
    await writeAudit(tx, {
      actor,
      action: "renewal.budget",
      entityType: ENTITY,
      entityId: id,
      after: { newCost: newCost?.toString() ?? null, approvalRequested: increase },
    });
    return { item: await tx.renewalItem.findUniqueOrThrow({ where: { id } }), approvalRequested: increase };
  });
}

/** Event handler: an approved price increase applies the new cost. */
export async function applyApprovedPrice(tx: Tx, renewalId: string, approvalId: string) {
  const approval = await tx.approvalRequest.findUnique({ where: { id: approvalId } });
  const item = await tx.renewalItem.findUnique({ where: { id: renewalId } });
  if (!approval?.amount || !item || item.status === "cancelled") return;
  await tx.renewalItem.update({
    where: { id: renewalId },
    data: { cost: approval.amount, status: "budget_confirmed", version: { increment: 1 } },
  });
  await tx.renewalEvent.create({
    data: {
      renewalId,
      cycleDueDate: item.renewalDate,
      stage: "budget",
      decision: "price_approved",
      amount: approval.amount,
      currency: item.currency,
    },
  });
}

/** REN-02 30-day step: payment prepared (Admin/Ops or Finance). */
export async function preparePayment(actor: Actor, id: string, version: number) {
  const ctx = { action: "renewal.prepare", entityType: ENTITY, entityId: id };
  const user = await requireHuman(actor, ctx);
  await requireArea(actor, "renewals", "limited", ctx);
  const item = await liveItem(id);
  return prisma.$transaction(async (tx) => {
    const res = await tx.renewalItem.updateMany({
      where: { id, version },
      data: { status: "payment_prepared", version: { increment: 1 } },
    });
    if (res.count === 0) throw new ConflictError();
    await tx.renewalEvent.create({
      data: {
        renewalId: id,
        cycleDueDate: item.renewalDate,
        stage: "prepare",
        decision: "prepared",
        actorId: user.userId,
      },
    });
    await writeAudit(tx, { actor, action: "renewal.prepare", entityType: ENTITY, entityId: id });
    return tx.renewalItem.findUniqueOrThrow({ where: { id } });
  });
}

/**
 * REN-S4 / REN-07: paid → receipt required → next renewal date = date + cycle → new reminder cycle.
 * P-4: a signed-in Finance user or Owner with a fresh step-up; never the automation engine.
 */
export async function markRenewalPaid(
  actor: Actor,
  id: string,
  input: {
    amount: string;
    paidOn: string;
    receipt: { name: string; bytes: Buffer } | null;
    version: number;
    note?: string;
  },
  now: Date = new Date(),
) {
  const ctx = { action: "renewal.mark_paid", entityType: ENTITY, entityId: id };
  const user = await requireHuman(actor, ctx);
  await requireArea(actor, "renewals", "limited", ctx);
  if (!canRecordPayment(user)) {
    await writeAudit(prisma, { ...ctx, actor, outcome: "denied", meta: { reason: "finance or owner only (P-4)" } });
    throw new ForbiddenError("Only Finance or an Owner can record a payment.");
  }
  requireStepUp(user, now);
  const item = await liveItem(id);
  if (!input.receipt)
    throw new ValidationError("Upload the receipt — a renewal can't be marked paid without it.", {
      receipt: "Required",
    });
  if (!/^\d+(\.\d{1,2})?$/.test(input.amount))
    throw new ValidationError("Enter the amount paid.", { amount: "Invalid" });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.paidOn))
    throw new ValidationError("Enter the payment date.", { paidOn: "Use YYYY-MM-DD" });
  if (input.paidOn > toDateKey(now, TIME_ZONE))
    throw new ValidationError("The payment date can't be in the future.", { paidOn: "Future date" });

  const cal = await loadCalendar();
  const todayKey = toDateKey(now, TIME_ZONE);
  const dueKey = keyOf(item.renewalDate);
  const nextKey = addCycle(dueKey, item.billingCycle, item.cycleMonths);
  const plan = planNextAction({ ...item, renewalDate: asDate(nextKey) }, todayKey, cal);
  const paidAt = new Date(`${input.paidOn}T12:00:00+05:30`);

  return prisma.$transaction(async (tx) => {
    const res = await tx.renewalItem.updateMany({
      where: { id, version: input.version },
      data: {
        renewalDate: asDate(nextKey),
        status: "active",
        nextAction: plan.nextAction,
        nextActionDueAt: plan.nextActionDueAt,
        version: { increment: 1 },
      },
    });
    if (res.count === 0) throw new ConflictError();
    const receiptFileId = await saveUpload(tx, user, input.receipt!, { entityType: ENTITY, entityId: id });
    await closeTasksFor(tx, ENTITY, id, "done", now);
    const event = await tx.renewalEvent.create({
      data: {
        renewalId: id,
        cycleDueDate: item.renewalDate,
        stage: "paid",
        decision: input.paidOn <= dueKey ? "on_time" : "late",
        amount: dec(input.amount),
        currency: item.currency,
        paidAt,
        receiptFileId,
        note: input.note,
        actorId: user.userId,
      },
    });
    const expenseId = await onRenewalPaid(tx, user, item, event, now);
    const linked = expenseId ? await tx.renewalEvent.update({ where: { id: event.id }, data: { expenseId } }) : event;
    await writeAudit(tx, {
      actor,
      action: "renewal.mark_paid",
      entityType: ENTITY,
      entityId: id,
      after: { amount: input.amount, paidOn: input.paidOn, nextRenewalDate: nextKey },
    });
    await emitEvent(tx, {
      type: "renewal.paid",
      entityType: ENTITY,
      entityId: id,
      actor,
      payload: { name: item.name, cycleDueDate: dueKey, paidOn: input.paidOn, nextRenewalDate: nextKey, expenseId },
    });
    return { item: await tx.renewalItem.findUniqueOrThrow({ where: { id } }), event: linked };
  });
}

// ─── Queries ─────────────────────────────────────────────────────────────────

export type RenewalView =
  "all" | "due30" | "due60" | "due90" | "unpaid" | "no_owner" | "personal" | "drafts" | "cancelled";

export const VIEW_LABELS: Record<RenewalView, string> = {
  all: "All live",
  due30: "Due ≤ 30 days",
  due60: "Due ≤ 60 days",
  due90: "Due ≤ 90 days",
  unpaid: "Unpaid (due / lapsed)",
  no_owner: "No owner",
  personal: "Personal account",
  drafts: "Drafts",
  cancelled: "Cancelled",
};

export function viewWhere(view: RenewalView, todayKey: string): Prisma.RenewalItemWhereInput {
  const within = (days: number) => ({
    status: { in: LIVE },
    renewalDate: { lte: asDate(addDaysToKey(todayKey, days)) },
  });
  switch (view) {
    case "due30":
      return within(30);
    case "due60":
      return within(60);
    case "due90":
      return within(90);
    case "unpaid":
      return { status: { in: ["due", "lapsed"] } };
    case "no_owner":
      // P-2: drafts without an owner, and live items whose owner has left (REN-S7, REN-S9).
      return {
        OR: [
          { ownerId: null, status: { not: "cancelled" } },
          { status: { in: LIVE }, owner: { status: "deactivated" } },
        ],
      };
    case "personal":
      return { status: { in: LIVE }, registeredToCompanyAccount: false };
    case "drafts":
      return { status: "draft" };
    case "cancelled":
      return { status: "cancelled" };
    default:
      return { status: { in: LIVE } };
  }
}

export async function listRenewals(
  actor: Actor,
  filter: { view?: RenewalView; kind?: RenewalKind; businessUnitId?: string; q?: string } = {},
  now: Date = new Date(),
) {
  await requireArea(actor, "renewals", "limited", { action: "renewal.list", entityType: ENTITY });
  const todayKey = toDateKey(now, TIME_ZONE);
  const q = filter.q?.trim();
  return prisma.renewalItem.findMany({
    where: {
      deletedAt: null,
      ...viewWhere(filter.view ?? "all", todayKey),
      ...(filter.kind ? { kind: filter.kind } : {}),
      ...(filter.businessUnitId ? { businessUnitId: filter.businessUnitId } : {}),
      ...(q
        ? {
            OR: [
              { name: { contains: q, mode: "insensitive" } },
              { provider: { contains: q, mode: "insensitive" } },
              { number: q },
            ],
          }
        : {}),
    },
    include: { owner: { select: { id: true, name: true, status: true } } },
    orderBy: [{ renewalDate: "asc" }, { name: "asc" }],
    take: 500,
  });
}

export async function renewalCounts(actor: Actor, now: Date = new Date()) {
  await requireArea(actor, "renewals", "limited", { action: "renewal.counts", entityType: ENTITY });
  const todayKey = toDateKey(now, TIME_ZONE);
  const views: RenewalView[] = ["all", "due30", "due60", "due90", "unpaid", "no_owner", "personal", "drafts"];
  const counts = await Promise.all(
    views.map((v) => prisma.renewalItem.count({ where: { deletedAt: null, ...viewWhere(v, todayKey) } })),
  );
  const value30 = await prisma.renewalItem.findMany({
    where: { deletedAt: null, ...viewWhere("due30", todayKey) },
    select: { cost: true, currency: true, fxRate: true },
  });
  const totalValue30 = value30.reduce(
    (sum, r) => sum.plus(toBase(r.cost, r.currency, r.currency === BASE_CURRENCY ? 1 : r.fxRate)),
    dec(0),
  );
  return { ...(Object.fromEntries(views.map((v, i) => [v, counts[i]])) as Record<RenewalView, number>), totalValue30 };
}

export async function getRenewal(actor: Actor, id: string) {
  await requireArea(actor, "renewals", "limited", { action: "renewal.view", entityType: ENTITY, entityId: id });
  const item = await prisma.renewalItem.findFirst({
    where: { id, deletedAt: null },
    include: {
      owner: { select: { id: true, name: true, status: true } },
      credentialHolder: { select: { id: true, name: true, status: true } },
      twoFactorHolder: { select: { id: true, name: true, status: true } },
      events: { orderBy: { createdAt: "desc" }, take: 100 },
    },
  });
  if (!item) throw new NotFoundError("Renewal not found.");
  const tasks = await prisma.task.findMany({
    where: { relatedEntityType: ENTITY, relatedEntityId: id, deletedAt: null },
    orderBy: { createdAt: "desc" },
    take: 20,
    include: { owner: { select: { name: true } } },
  });
  const approvals = await prisma.approvalRequest.findMany({
    where: { subjectType: ENTITY, subjectId: id },
    orderBy: { createdAt: "desc" },
    take: 10,
  });
  return { item, tasks, approvals };
}

export async function renewalsInMonth(actor: Actor, year: number, month: number) {
  await requireArea(actor, "renewals", "limited", { action: "renewal.calendar", entityType: ENTITY });
  const from = new Date(Date.UTC(year, month - 1, 1));
  const to = new Date(Date.UTC(year, month, 1));
  return prisma.renewalItem.findMany({
    where: { deletedAt: null, status: { in: [...LIVE, "draft"] }, renewalDate: { gte: from, lt: to } },
    select: { id: true, name: true, kind: true, renewalDate: true, status: true, cost: true, currency: true },
    orderBy: { renewalDate: "asc" },
  });
}

// ─── Reminder job (REN-01/02, REN-S1..S3) ─────────────────────────────────────

export interface ReminderReport {
  stageTasks: number;
  due: number;
  lapsed: number;
}

async function activeOwners(tx: Tx): Promise<string[]> {
  const rows = await tx.user.findMany({
    where: { status: "active", roles: { some: { role: { key: "owner" } } } },
    select: { id: true },
    orderBy: { createdAt: "asc" },
  });
  return rows.map((r) => r.id);
}

/** Daily: stage reminders on 90/60/30/7 (working-day adjusted), due-date escalation, lapse flag. */
export async function runRenewalReminders(now: Date = new Date()): Promise<ReminderReport> {
  const cal = await loadCalendar();
  const todayKey = toDateKey(now, TIME_ZONE);
  const items = await prisma.renewalItem.findMany({ where: { deletedAt: null, status: { in: LIVE } } });
  const report: ReminderReport = { stageTasks: 0, due: 0, lapsed: 0 };
  const sys = systemActor("renewals.remind");

  for (const item of items) {
    const dueKey = keyOf(item.renewalDate);
    await prisma.$transaction(async (tx) => {
      const ownerId = item.ownerId;
      if (todayKey > dueKey) {
        // Day +1 and still unpaid → lapsed-risk (red banner on the CEO dashboard).
        if (item.status !== "lapsed") {
          await tx.renewalItem.update({
            where: { id: item.id },
            data: {
              status: "lapsed",
              nextAction: `Lapsed — pay now or cancel: ${item.name}`,
              nextActionDueAt: endOfDay(seekWorkingDay(todayKey, cal, 1), cal),
              version: { increment: 1 },
            },
          });
          await tx.renewalEvent.create({
            data: { renewalId: item.id, cycleDueDate: item.renewalDate, stage: "lapsed" },
          });
          for (const userId of new Set([...(ownerId ? [ownerId] : []), ...(await activeOwners(tx))])) {
            await notify(
              tx,
              {
                userId,
                type: "renewal.alert",
                title: `Lapsed: ${item.name}`,
                body: `${KIND_LABELS[item.kind]} at ${item.provider} passed its renewal date (${dueKey}) unpaid.`,
                link: `/renewals/${item.id}`,
                priority: "urgent",
              },
              now,
            );
          }
          await emitEvent(tx, {
            type: "renewal.lapsed",
            entityType: ENTITY,
            entityId: item.id,
            actor: sys,
            payload: { name: item.name, dueKey },
          });
          report.lapsed++;
        }
        return;
      }
      if (todayKey === dueKey) {
        // REN-S2: due and unpaid → escalate to an Owner.
        if (item.status !== "due") {
          await tx.renewalItem.update({
            where: { id: item.id },
            data: {
              status: "due",
              nextAction: `Due today — pay or escalate: ${item.name}`,
              nextActionDueAt: endOfDay(todayKey, cal),
              version: { increment: 1 },
            },
          });
          await tx.renewalEvent.create({ data: { renewalId: item.id, cycleDueDate: item.renewalDate, stage: "due" } });
          const owners = await activeOwners(tx);
          const escalateTo = owners.find((o) => o !== ownerId) ?? owners[0] ?? ownerId;
          if (escalateTo) {
            await createSystemTask(tx, {
              sourceKey: `renewal:${item.id}:${dueKey}:due`,
              source: "renewal",
              title: `Due today, unpaid: ${item.name} (${item.provider})`,
              ownerId: escalateTo,
              dueAt: endOfDay(todayKey, cal),
              priority: "urgent",
              relatedEntityType: ENTITY,
              relatedEntityId: item.id,
              link: `/renewals/${item.id}`,
            });
          }
          if (ownerId) {
            await notify(
              tx,
              {
                userId: ownerId,
                type: "renewal.alert",
                title: `Due today: ${item.name}`,
                body: "Pay it today or record the decision.",
                link: `/renewals/${item.id}`,
                priority: "urgent",
              },
              now,
            );
          }
          report.due++;
        }
        return;
      }
      const plan = planNextAction(item, todayKey, cal);
      if (!plan.stage || !ownerId) return;
      const offsets = [...item.reminderOffsets].sort((a, b) => b - a);
      const reached = offsets.filter((o) => reminderDate(dueKey, o, cal) <= todayKey);
      const offset = reached[reached.length - 1];
      const task = await createSystemTask(tx, {
        sourceKey: `renewal:${item.id}:${dueKey}:${offset}`,
        source: "renewal",
        title: plan.nextAction,
        notes:
          item.autoRenew && plan.stage === "urgent"
            ? "Auto-renew is on — reminders stay on as a backup (REN-03)."
            : undefined,
        ownerId,
        dueAt: plan.nextActionDueAt,
        priority: plan.stage === "urgent" ? "urgent" : plan.stage === "prepare" ? "high" : "normal",
        relatedEntityType: ENTITY,
        relatedEntityId: item.id,
        link: `/renewals/${item.id}`,
      });
      if (!task) return;
      await tx.renewalItem.update({
        where: { id: item.id },
        data: {
          nextAction: plan.nextAction,
          nextActionDueAt: plan.nextActionDueAt,
          ...(item.status === "active" ? { status: "reviewing" } : {}),
          version: { increment: 1 },
        },
      });
      await tx.renewalEvent.create({
        data: { renewalId: item.id, cycleDueDate: item.renewalDate, stage: plan.stage, note: `${offset}-day reminder` },
      });
      await emitEvent(tx, {
        type: "renewal.stage_reached",
        entityType: ENTITY,
        entityId: item.id,
        actor: sys,
        payload: { stage: plan.stage, offset, name: item.name },
      });
      report.stageTasks++;
    });
  }
  return report;
}

// ─── Quarterly subscription audit (REN-04, REN-S10) ──────────────────────────

const SUBSCRIPTION_KINDS: RenewalKind[] = ["software_saas", "email", "ai_service", "hosting", "licence", "other"];
const AUDIT_CATCH_UP_DAYS = 10;

export function quarterOf(key: string): { period: string; firstMonth: number; year: number } {
  const [y, m] = key.split("-").map(Number);
  const q = Math.floor((m - 1) / 3) + 1;
  return { period: `${y}-Q${q}`, firstMonth: (q - 1) * 3 + 1, year: y };
}

/** Job: on the first working day of Jan / Apr / Jul / Oct, open the audit and task Admin/Ops with it. */
export async function runQuarterlyAudit(now: Date = new Date()): Promise<string | null> {
  const cal = await loadCalendar();
  const todayKey = toDateKey(now, TIME_ZONE);
  const { period, firstMonth, year } = quarterOf(todayKey);
  const firstWorking = seekWorkingDay(`${year}-${String(firstMonth).padStart(2, "0")}-01`, cal, 1);
  // Opens on the first working day; a 10-day catch-up window covers a worker that was down that day.
  if (todayKey < firstWorking || todayKey > addDaysToKey(firstWorking, AUDIT_CATCH_UP_DAYS)) return null;
  if (await prisma.subscriptionAudit.findUnique({ where: { period } })) return null;
  return openAudit(period, todayKey, cal);
}

async function openAudit(period: string, todayKey: string, cal: WorkCalendar): Promise<string> {
  return prisma.$transaction(async (tx) => {
    const adminOps = await tx.user.findMany({
      where: { status: "active", roles: { some: { role: { key: "admin_ops" } } } },
      select: { id: true },
      orderBy: { createdAt: "asc" },
    });
    const ownerId = adminOps[0]?.id ?? (await activeOwners(tx))[0];
    const subs = await tx.renewalItem.findMany({
      where: { deletedAt: null, status: { in: LIVE }, kind: { in: SUBSCRIPTION_KINDS } },
      select: { id: true },
    });
    const audit = await tx.subscriptionAudit.create({
      data: { period, ownerId: ownerId ?? null, items: { create: subs.map((s) => ({ renewalId: s.id })) } },
    });
    if (ownerId) {
      await createSystemTask(tx, {
        sourceKey: `subscription-audit:${period}`,
        source: "audit",
        title: `Quarterly subscription audit ${period} (${subs.length} subscriptions)`,
        notes:
          "For each: still used? seats used vs paid? cost vs value (1–5)? owner confirmed? → keep / reduce seats / cancel.",
        ownerId,
        dueAt: endOfDay(seekWorkingDay(addDaysToKey(todayKey, 10), cal, 1), cal),
        priority: "high",
        relatedEntityType: "SubscriptionAudit",
        relatedEntityId: audit.id,
        link: `/renewals?tab=audit`,
      });
    }
    await writeAudit(tx, {
      actor: systemActor("renewals.audit"),
      action: "subscription_audit.open",
      entityType: "SubscriptionAudit",
      entityId: audit.id,
      meta: { period, items: subs.length },
    });
    return audit.id;
  });
}

/** Admin action: open the current quarter's audit now (e.g. first quarter after go-live). */
export async function openAuditNow(actor: Actor, now: Date = new Date()) {
  const ctx = { action: "subscription_audit.open", entityType: "SubscriptionAudit" };
  await requireHuman(actor, ctx);
  await requireArea(actor, "renewals", "full", ctx);
  const cal = await loadCalendar();
  const todayKey = toDateKey(now, TIME_ZONE);
  const { period } = quarterOf(todayKey);
  const existing = await prisma.subscriptionAudit.findUnique({ where: { period } });
  if (existing) return existing.id;
  return openAudit(period, todayKey, cal);
}

export const auditItemInput = z.object({
  stillUsed: z.boolean(),
  seatsUsed: z.number().int().min(0).max(100_000).optional(),
  valueScore: z.number().int().min(1).max(5),
  ownerConfirmed: z.boolean(),
  outcome: z.enum(["keep", "reduce", "cancel"]),
  notes: z.string().trim().max(1000).optional(),
});

export async function reviewAuditItem(
  actor: Actor,
  itemId: string,
  raw: z.input<typeof auditItemInput>,
  now: Date = new Date(),
) {
  const ctx = { action: "subscription_audit.review", entityType: "SubscriptionAuditItem", entityId: itemId };
  const user = await requireHuman(actor, ctx);
  await requireArea(actor, "renewals", "full", ctx);
  const parsed = auditItemInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0]?.message ?? "Answer every question");
  const input = parsed.data;
  if (!input.stillUsed && input.outcome === "keep")
    throw new ValidationError("A subscription that is not used can't be kept — reduce or cancel it.");
  const row = await prisma.subscriptionAuditItem.findUnique({
    where: { id: itemId },
    include: { audit: true, renewal: true },
  });
  if (!row) throw new NotFoundError("Audit item not found.");
  if (row.audit.status !== "open") throw new ValidationError("This audit is already completed.");
  const cal = await loadCalendar();
  const todayKey = toDateKey(now, TIME_ZONE);
  return prisma.$transaction(async (tx) => {
    await tx.subscriptionAuditItem.update({
      where: { id: itemId },
      data: { ...input, reviewedById: user.userId, reviewedAt: now },
    });
    await tx.renewalItem.update({ where: { id: row.renewalId }, data: { lastAuditAt: now } });
    if (input.outcome !== "keep") {
      await createSystemTask(tx, {
        sourceKey: `subscription-audit:${row.auditId}:${row.renewalId}:${input.outcome}`,
        source: "audit",
        title:
          input.outcome === "cancel"
            ? `Cancel subscription: ${row.renewal.name}`
            : `Reduce seats: ${row.renewal.name}${input.seatsUsed !== undefined ? ` (to ${input.seatsUsed})` : ""}`,
        ownerId: row.renewal.ownerId ?? user.userId,
        dueAt: endOfDay(seekWorkingDay(addDaysToKey(todayKey, 5), cal, 1), cal),
        priority: "high",
        relatedEntityType: ENTITY,
        relatedEntityId: row.renewalId,
        link: `/renewals/${row.renewalId}`,
      });
    }
    await writeAudit(tx, {
      actor,
      action: "subscription_audit.review",
      entityType: "SubscriptionAuditItem",
      entityId: itemId,
      after: input,
    });
  });
}

export async function completeAudit(actor: Actor, auditId: string, now: Date = new Date()) {
  const ctx = { action: "subscription_audit.complete", entityType: "SubscriptionAudit", entityId: auditId };
  const user = await requireHuman(actor, ctx);
  await requireArea(actor, "renewals", "full", ctx);
  const audit = await prisma.subscriptionAudit.findUnique({ where: { id: auditId }, include: { items: true } });
  if (!audit) throw new NotFoundError("Audit not found.");
  const open = audit.items.filter((i) => !i.outcome).length;
  if (open) throw new ValidationError(`${open} subscription${open === 1 ? " is" : "s are"} not reviewed yet.`);
  await prisma.$transaction(async (tx) => {
    await tx.subscriptionAudit.update({
      where: { id: auditId },
      data: { status: "completed", completedAt: now, completedById: user.userId },
    });
    await closeTasksFor(tx, "SubscriptionAudit", auditId, "done", now);
    await writeAudit(tx, {
      actor,
      action: "subscription_audit.complete",
      entityType: "SubscriptionAudit",
      entityId: auditId,
    });
  });
}

export async function listAudits(actor: Actor) {
  await requireArea(actor, "renewals", "limited", {
    action: "subscription_audit.list",
    entityType: "SubscriptionAudit",
  });
  return prisma.subscriptionAudit.findMany({
    orderBy: { period: "desc" },
    take: 8,
    include: {
      items: {
        include: {
          renewal: {
            select: { id: true, name: true, kind: true, cost: true, currency: true, seats: true, billingCycle: true },
          },
        },
        orderBy: { renewal: { name: "asc" } },
      },
    },
  });
}

export { canRecordPayment };
