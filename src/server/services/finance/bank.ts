/**
 * Bank accounts and reconciliation (FIN-12, FIN-10 cash position).
 *
 * Statement CSVs differ between Sri Lankan banks, so every account keeps its
 * own column mapping. Imported lines are de-duplicated, then auto-matched:
 * money in ↔ recorded payments, money out ↔ paid expenses — by amount, date
 * (± 5 days) and reference. What cannot be matched unambiguously stays on the
 * unmatched list for a person.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma, type Tx } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { requireArea, requireHuman } from "@/server/policies/access";
import type { Actor, UserActor } from "@/server/policies/actor";
import { splitCsvLine } from "@/server/services/calendar";
import { BASE_CURRENCY, TIME_ZONE } from "@/config/brand";
import { dec, isCurrencyCode } from "@/lib/money";
import { dateOnly } from "@/lib/periods";
import { addDaysToKey, toDateKey } from "@/lib/workdays";

const ENTITY = "BankTransaction";
export const MAX_STATEMENT_BYTES = 2 * 1024 * 1024;
export const MATCH_WINDOW_DAYS = 5;

export const DATE_FORMATS = [
  "YYYY-MM-DD",
  "DD/MM/YYYY",
  "MM/DD/YYYY",
  "DD-MM-YYYY",
  "DD.MM.YYYY",
  "DD-MMM-YYYY",
  "DD MMM YYYY",
] as const;

/** Column names (matched case-insensitively against the header) or 1-based column numbers. */
export const csvMappingSchema = z
  .object({
    date: z.string().trim().min(1),
    description: z.string().trim().min(1),
    reference: z.string().trim().optional(),
    /** One signed amount column … */
    amount: z.string().trim().optional(),
    /** … or separate debit (money out) and credit (money in) columns. */
    debit: z.string().trim().optional(),
    credit: z.string().trim().optional(),
    dateFormat: z.enum(DATE_FORMATS).default("DD/MM/YYYY"),
    /** Lines before the header row (bank name, account number …). */
    skipRows: z.number().int().min(0).max(20).default(0),
  })
  .refine((m) => !!m.amount || (!!m.debit && !!m.credit), {
    message: "Map either a signed amount column or both debit and credit columns.",
  });
export type CsvMapping = z.output<typeof csvMappingSchema>;

export const DEFAULT_MAPPING: CsvMapping = {
  date: "Date",
  description: "Description",
  reference: "Reference",
  debit: "Debit",
  credit: "Credit",
  dateFormat: "DD/MM/YYYY",
  skipRows: 0,
};

const MONTHS: Record<string, string> = {
  jan: "01",
  feb: "02",
  mar: "03",
  apr: "04",
  may: "05",
  jun: "06",
  jul: "07",
  aug: "08",
  sep: "09",
  oct: "10",
  nov: "11",
  dec: "12",
};

export function parseStatementDate(raw: string, format: CsvMapping["dateFormat"]): string | null {
  const v = raw.trim();
  let y: string, m: string, d: string;
  let parts: RegExpExecArray | null;
  switch (format) {
    case "YYYY-MM-DD":
      if (!(parts = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(v))) return null;
      [, y, m, d] = parts;
      break;
    case "DD/MM/YYYY":
    case "DD-MM-YYYY":
    case "DD.MM.YYYY":
      if (!(parts = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/.exec(v))) return null;
      [, d, m, y] = parts;
      break;
    case "MM/DD/YYYY":
      if (!(parts = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(v))) return null;
      [, m, d, y] = parts;
      break;
    case "DD-MMM-YYYY":
    case "DD MMM YYYY": {
      if (!(parts = /^(\d{1,2})[- ]([A-Za-z]{3})[A-Za-z]*[- ](\d{4})/.exec(v))) return null;
      const mm = MONTHS[parts[2].toLowerCase()];
      if (!mm) return null;
      [d, m, y] = [parts[1], mm, parts[3]];
      break;
    }
  }
  const key = `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  const check = new Date(`${key}T00:00:00Z`);
  return Number.isNaN(check.getTime()) || check.toISOString().slice(0, 10) !== key ? null : key;
}

/** "1,250.00", "(1,250.00)", "-1250", "1250.00 CR" → signed Decimal string. */
export function parseStatementAmount(raw: string): string | null {
  let v = raw
    .trim()
    .replace(/[\s,]/g, "")
    .replace(/^LKR|^Rs\.?/i, "");
  if (!v) return null;
  let sign = 1;
  if (/^\(.*\)$/.test(v)) {
    sign = -1;
    v = v.slice(1, -1);
  }
  if (/DR$/i.test(v)) {
    sign = -1;
    v = v.slice(0, -2);
  } else if (/CR$/i.test(v)) v = v.slice(0, -2);
  if (v.startsWith("-")) {
    sign = -sign;
    v = v.slice(1);
  }
  if (!/^\d+(\.\d{1,2})?$/.test(v)) return null;
  return (sign < 0 ? "-" : "") + v;
}

export interface StatementLine {
  date: string;
  description: string;
  reference: string | null;
  amount: string;
}

/** Parse a statement CSV with a mapping. All-or-nothing: any bad row stops the import (P-6). */
export function parseStatement(
  csv: string,
  mapping: CsvMapping,
): { lines: StatementLine[]; errors: { line: number; message: string }[] } {
  const all = csv.replace(/^﻿/, "").split(/\r?\n/);
  const headerIndex = mapping.skipRows;
  const header = splitCsvLine(all[headerIndex] ?? "").map((h) => h.toLowerCase());
  const col = (name: string | undefined): number => {
    if (!name) return -1;
    if (/^\d+$/.test(name)) return Number(name) - 1;
    return header.indexOf(name.toLowerCase());
  };
  const idx = {
    date: col(mapping.date),
    description: col(mapping.description),
    reference: col(mapping.reference),
    amount: col(mapping.amount),
    debit: col(mapping.debit),
    credit: col(mapping.credit),
  };
  const errors: { line: number; message: string }[] = [];
  if (idx.date < 0 || idx.description < 0)
    errors.push({
      line: headerIndex + 1,
      message: `Header must contain the mapped "${mapping.date}" and "${mapping.description}" columns.`,
    });
  if (mapping.amount ? idx.amount < 0 : idx.debit < 0 || idx.credit < 0)
    errors.push({ line: headerIndex + 1, message: "The mapped amount column(s) are not in the header." });
  if (errors.length) return { lines: [], errors };
  const lines: StatementLine[] = [];
  for (let i = headerIndex + 1; i < all.length; i++) {
    if (!all[i].trim()) continue;
    const cells = splitCsvLine(all[i]);
    const date = parseStatementDate(cells[idx.date] ?? "", mapping.dateFormat);
    let amount: string | null;
    if (mapping.amount) amount = parseStatementAmount(cells[idx.amount] ?? "");
    else {
      const debit = parseStatementAmount(cells[idx.debit] ?? "");
      const credit = parseStatementAmount(cells[idx.credit] ?? "");
      amount =
        credit && dec(credit).abs().gt(0)
          ? dec(credit).abs().toFixed(2)
          : debit && dec(debit).abs().gt(0)
            ? dec(debit).abs().negated().toFixed(2)
            : null;
    }
    if (!date)
      errors.push({ line: i + 1, message: `Date "${cells[idx.date] ?? ""}" doesn't match ${mapping.dateFormat}.` });
    else if (!amount || dec(amount).isZero()) errors.push({ line: i + 1, message: "No amount on this line." });
    else
      lines.push({
        date,
        description: (cells[idx.description] ?? "").slice(0, 300),
        reference: idx.reference >= 0 ? cells[idx.reference]?.slice(0, 120) || null : null,
        amount: dec(amount).toFixed(2),
      });
  }
  return { lines, errors };
}

async function requireFinanceUser(actor: Actor, action: string, entityId?: string): Promise<UserActor> {
  const ctx = { action, entityType: ENTITY, entityId };
  const user = await requireHuman(actor, ctx);
  await requireArea(actor, "finance", "full", ctx);
  if (!user.isOwner && !user.roleKeys.includes("finance"))
    throw new ForbiddenError("Only Finance or an Owner can reconcile the bank.");
  return user;
}

export const bankAccountInput = z.object({
  name: z.string().trim().min(2).max(80),
  bankName: z.string().trim().min(2).max(80),
  accountLast4: z.string().regex(/^\d{4}$/, "Last 4 digits only"),
  currency: z.string().default(BASE_CURRENCY),
  balance: z.string().regex(/^-?\d+(\.\d{1,2})?$/, "Opening balance"),
  balanceAsOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  csvMapping: csvMappingSchema.optional(),
});

export async function createBankAccount(actor: Actor, raw: z.input<typeof bankAccountInput>) {
  await requireFinanceUser(actor, "bank_account.create");
  const p = bankAccountInput.safeParse(raw);
  if (!p.success) throw new ValidationError(p.error.issues[0]?.message ?? "Invalid bank account");
  if (!isCurrencyCode(p.data.currency.toUpperCase())) throw new ValidationError("Use a 3-letter currency code.");
  return prisma.$transaction(async (tx) => {
    const a = await tx.bankAccount.create({
      data: {
        name: p.data.name,
        bankName: p.data.bankName,
        accountLast4: p.data.accountLast4,
        currency: p.data.currency.toUpperCase(),
        balance: dec(p.data.balance),
        balanceAsOf: dateOnly(p.data.balanceAsOf),
        csvMapping: (p.data.csvMapping ?? DEFAULT_MAPPING) as Prisma.InputJsonValue,
      },
    });
    await writeAudit(tx, {
      actor,
      action: "bank_account.create",
      entityType: "BankAccount",
      entityId: a.id,
      after: { name: a.name, bankName: a.bankName, last4: a.accountLast4 },
    });
    return a;
  });
}

export async function updateBankAccount(
  actor: Actor,
  id: string,
  input: { balance?: string; balanceAsOf?: string; csvMapping?: z.input<typeof csvMappingSchema>; active?: boolean },
) {
  await requireFinanceUser(actor, "bank_account.update", id);
  const before = await prisma.bankAccount.findUnique({ where: { id } });
  if (!before) throw new NotFoundError("Bank account not found.");
  const mapping = input.csvMapping ? csvMappingSchema.safeParse(input.csvMapping) : null;
  if (mapping && !mapping.success) throw new ValidationError(mapping.error.issues[0]?.message ?? "Invalid mapping");
  if (input.balance !== undefined && !/^-?\d+(\.\d{1,2})?$/.test(input.balance))
    throw new ValidationError("Enter the balance.", { balance: "Invalid" });
  return prisma.$transaction(async (tx) => {
    const a = await tx.bankAccount.update({
      where: { id },
      data: {
        ...(input.balance !== undefined ? { balance: dec(input.balance) } : {}),
        ...(input.balanceAsOf ? { balanceAsOf: dateOnly(input.balanceAsOf) } : {}),
        ...(mapping?.success ? { csvMapping: mapping.data as Prisma.InputJsonValue } : {}),
        ...(input.active !== undefined ? { active: input.active } : {}),
      },
    });
    await writeAudit(tx, {
      actor,
      action: "bank_account.update",
      entityType: "BankAccount",
      entityId: id,
      before: { balance: before.balance.toString(), balanceAsOf: before.balanceAsOf },
      after: { balance: a.balance.toString(), balanceAsOf: a.balanceAsOf },
    });
    return a;
  });
}

/** Import a statement. Lines already imported (same account, date, amount, text, position) are skipped. */
export async function importStatement(actor: Actor, bankAccountId: string, csv: string, now: Date = new Date()) {
  const user = await requireFinanceUser(actor, "bank.import", bankAccountId);
  if (Buffer.byteLength(csv) > MAX_STATEMENT_BYTES)
    throw new ValidationError("The statement is larger than 2 MB — split it by month.");
  const account = await prisma.bankAccount.findUnique({ where: { id: bankAccountId } });
  if (!account) throw new NotFoundError("Bank account not found.");
  const mapping = csvMappingSchema.parse(account.csvMapping ?? DEFAULT_MAPPING);
  const { lines, errors } = parseStatement(csv, mapping);
  if (errors.length) return { imported: 0, skipped: 0, matched: 0, errors };
  if (!lines.length) throw new ValidationError("The statement has no lines.");
  const seen = new Map<string, number>();
  let imported = 0;
  let skipped = 0;
  await prisma.$transaction(async (tx) => {
    for (const l of lines) {
      const base = `${bankAccountId}|${l.date}|${l.amount}|${l.description}|${l.reference ?? ""}`;
      const n = (seen.get(base) ?? 0) + 1;
      seen.set(base, n);
      const importKey = createHash("sha256").update(`${base}|${n}`).digest("hex");
      const existing = await tx.bankTransaction.findUnique({ where: { importKey }, select: { id: true } });
      if (existing) {
        skipped++;
        continue;
      }
      await tx.bankTransaction.create({
        data: {
          bankAccountId,
          importKey,
          date: dateOnly(l.date),
          description: l.description,
          reference: l.reference,
          amount: dec(l.amount),
          importedById: user.userId,
        },
      });
      imported++;
    }
    await writeAudit(tx, {
      actor,
      action: "bank.import",
      entityType: "BankAccount",
      entityId: bankAccountId,
      meta: { imported, skipped, lines: lines.length },
    });
  });
  const { matched } = await autoMatch(bankAccountId, now);
  return { imported, skipped, matched, errors: [] as { line: number; message: string }[] };
}

const near = (key: string) => ({
  gte: dateOnly(addDaysToKey(key, -MATCH_WINDOW_DAYS)),
  lte: dateOnly(addDaysToKey(key, MATCH_WINDOW_DAYS)),
});
const mentions = (text: string, ref: string | null | undefined) =>
  !!ref && ref.length >= 3 && text.toLowerCase().includes(ref.toLowerCase());

async function matchPayment(tx: Tx, txnId: string, paymentId: string, txnDate: Date, now: Date) {
  await tx.bankTransaction.update({ where: { id: txnId }, data: { status: "matched", matchedPaymentId: paymentId } });
  const p = await tx.payment.update({
    where: { id: paymentId },
    data: { bankTransactionId: txnId, reconciledAt: now },
  });
  // The bank credited the cheque — it is realised.
  if (p.method === "cheque" && p.status === "recorded")
    await tx.payment.update({ where: { id: paymentId }, data: { status: "realised", chequeRealisedOn: txnDate } });
}

/** Unambiguous matches only: exactly one candidate, or exactly one whose reference appears on the line. */
export async function autoMatch(bankAccountId: string, now: Date = new Date()): Promise<{ matched: number }> {
  const account = await prisma.bankAccount.findUniqueOrThrow({ where: { id: bankAccountId } });
  const open = await prisma.bankTransaction.findMany({
    where: { bankAccountId, status: "unmatched" },
    orderBy: { date: "asc" },
  });
  let matched = 0;
  for (const t of open) {
    const key = t.date.toISOString().slice(0, 10);
    const text = `${t.description} ${t.reference ?? ""}`;
    await prisma.$transaction(async (tx) => {
      if (t.amount.gt(0)) {
        const candidates = await tx.payment.findMany({
          where: {
            bankTransactionId: null,
            status: { not: "bounced" },
            method: { not: "cash" },
            currency: account.currency,
            amount: t.amount,
            receivedOn: near(key),
          },
        });
        const byRef = candidates.filter((c) => mentions(text, c.reference) || mentions(text, c.number));
        const pick = byRef.length === 1 ? byRef[0] : candidates.length === 1 ? candidates[0] : null;
        if (!pick) return;
        await matchPayment(tx, t.id, pick.id, t.date, now);
        matched++;
      } else {
        const taken = (
          await tx.bankTransaction.findMany({
            where: { matchedExpenseId: { not: null } },
            select: { matchedExpenseId: true },
          })
        ).map((x) => x.matchedExpenseId!);
        const from = dateOnly(addDaysToKey(key, -MATCH_WINDOW_DAYS));
        const to = new Date(dateOnly(addDaysToKey(key, MATCH_WINDOW_DAYS + 1)).getTime());
        const candidates = await tx.expense.findMany({
          where: {
            deletedAt: null,
            status: "paid",
            currency: account.currency,
            amount: t.amount.abs(),
            paidAt: { gte: from, lt: to },
            id: { notIn: taken },
          },
        });
        const byRef = candidates.filter((c) => mentions(text, c.number) || mentions(text, c.payeeName));
        const pick = byRef.length === 1 ? byRef[0] : candidates.length === 1 ? candidates[0] : null;
        if (!pick) return;
        await tx.bankTransaction.update({
          where: { id: t.id },
          data: { status: "matched", matchedExpenseId: pick.id },
        });
        matched++;
      }
    });
  }
  if (matched)
    await writeAudit(prisma, {
      actor: null,
      action: "bank.auto_match",
      entityType: "BankAccount",
      entityId: bankAccountId,
      meta: { matched },
    });
  return { matched };
}

export async function manualMatch(
  actor: Actor,
  txnId: string,
  target: { paymentId?: string; expenseId?: string },
  now: Date = new Date(),
) {
  await requireFinanceUser(actor, "bank.match", txnId);
  const t = await prisma.bankTransaction.findUnique({ where: { id: txnId }, include: { bankAccount: true } });
  if (!t) throw new NotFoundError("Bank line not found.");
  if (t.status !== "unmatched") throw new ValidationError("This line is already matched or ignored.");
  return prisma.$transaction(async (tx) => {
    if (target.paymentId) {
      if (t.amount.lte(0)) throw new ValidationError("Money out can't match a customer payment.");
      const p = await tx.payment.findUnique({ where: { id: target.paymentId } });
      if (!p || p.bankTransactionId || p.status === "bounced")
        throw new ValidationError("That payment is already reconciled or bounced.");
      if (p.currency !== t.bankAccount.currency || !p.amount.eq(t.amount))
        throw new ValidationError(
          `Amounts differ: bank ${t.amount.toFixed(2)} vs payment ${p.currency} ${p.amount.toFixed(2)}.`,
        );
      await matchPayment(tx, t.id, p.id, t.date, now);
    } else if (target.expenseId) {
      if (t.amount.gte(0)) throw new ValidationError("Money in can't match an expense.");
      const e = await tx.expense.findFirst({ where: { id: target.expenseId, deletedAt: null } });
      if (!e || e.status !== "paid") throw new ValidationError("Only a paid expense can be matched.");
      if (await tx.bankTransaction.findFirst({ where: { matchedExpenseId: e.id } }))
        throw new ValidationError("That expense is already matched to another bank line.");
      if (!e.amount.eq(t.amount.abs()))
        throw new ValidationError(
          `Amounts differ: bank ${t.amount.abs().toFixed(2)} vs expense ${e.amount.toFixed(2)}.`,
        );
      await tx.bankTransaction.update({ where: { id: t.id }, data: { status: "matched", matchedExpenseId: e.id } });
    } else throw new ValidationError("Choose a payment or an expense.");
    await writeAudit(tx, { actor, action: "bank.match", entityType: ENTITY, entityId: txnId, after: target });
    return tx.bankTransaction.findUniqueOrThrow({ where: { id: txnId } });
  });
}

/** Bank charges, transfers between own accounts, interest — reconciled without a record. */
export async function ignoreLine(actor: Actor, txnId: string, reason: string) {
  await requireFinanceUser(actor, "bank.ignore", txnId);
  if (reason.trim().length < 3)
    throw new ValidationError("Say why (e.g. bank charge, own transfer).", { reason: "Required" });
  return prisma.$transaction(async (tx) => {
    const res = await tx.bankTransaction.updateMany({
      where: { id: txnId, status: "unmatched" },
      data: { status: "ignored" },
    });
    if (res.count === 0) throw new ValidationError("Only an unmatched line can be ignored.");
    await writeAudit(tx, {
      actor,
      action: "bank.ignore",
      entityType: ENTITY,
      entityId: txnId,
      meta: { reason: reason.trim() },
    });
    return tx.bankTransaction.findUniqueOrThrow({ where: { id: txnId } });
  });
}

export async function unmatch(actor: Actor, txnId: string) {
  await requireFinanceUser(actor, "bank.unmatch", txnId);
  return prisma.$transaction(async (tx) => {
    const t = await tx.bankTransaction.findUnique({ where: { id: txnId } });
    if (!t || t.status === "unmatched") throw new ValidationError("This line is not matched.");
    if (t.matchedPaymentId)
      await tx.payment.update({
        where: { id: t.matchedPaymentId },
        data: { bankTransactionId: null, reconciledAt: null },
      });
    await tx.bankTransaction.update({
      where: { id: txnId },
      data: { status: "unmatched", matchedPaymentId: null, matchedExpenseId: null },
    });
    await writeAudit(tx, {
      actor,
      action: "bank.unmatch",
      entityType: ENTITY,
      entityId: txnId,
      before: { paymentId: t.matchedPaymentId, expenseId: t.matchedExpenseId },
    });
    return tx.bankTransaction.findUniqueOrThrow({ where: { id: txnId } });
  });
}

/** Entered balance + lines imported after the balance date. */
export async function cashPosition(db: Tx | typeof prisma = prisma) {
  const accounts = await db.bankAccount.findMany({ where: { active: true }, orderBy: { name: "asc" } });
  const out = [];
  for (const a of accounts) {
    const after = await db.bankTransaction.aggregate({
      where: { bankAccountId: a.id, date: { gt: a.balanceAsOf } },
      _sum: { amount: true },
      _max: { date: true },
    });
    const balance = a.balance.plus(after._sum.amount ?? 0);
    const asOf = after._max.date && after._max.date > a.balanceAsOf ? after._max.date : a.balanceAsOf;
    out.push({ ...a, current: balance, currentAsOf: asOf, lkr: a.currency === BASE_CURRENCY ? balance : null });
  }
  return out;
}

export async function bankOverview(actor: Actor, now: Date = new Date()) {
  await requireFinanceUser(actor, "bank.view");
  const [accounts, unmatched, recent] = await Promise.all([
    cashPosition(),
    prisma.bankTransaction.findMany({
      where: { status: "unmatched" },
      include: { bankAccount: { select: { name: true, currency: true } } },
      orderBy: { date: "desc" },
      take: 200,
    }),
    prisma.bankTransaction.findMany({
      where: { status: { not: "unmatched" } },
      orderBy: { date: "desc" },
      take: 30,
      include: { bankAccount: { select: { name: true } } },
    }),
  ]);
  const since = dateOnly(addDaysToKey(toDateKey(now, TIME_ZONE), -60));
  const [payments, expenses] = await Promise.all([
    prisma.payment.findMany({
      where: {
        bankTransactionId: null,
        status: { not: "bounced" },
        method: { not: "cash" },
        receivedOn: { gte: since },
      },
      include: { company: { select: { name: true } } },
      orderBy: { receivedOn: "desc" },
      take: 100,
    }),
    prisma.expense.findMany({
      where: { deletedAt: null, status: "paid", paidAt: { gte: since } },
      orderBy: { paidAt: "desc" },
      take: 100,
    }),
  ]);
  const matchedExpenseIds = new Set(
    (
      await prisma.bankTransaction.findMany({
        where: { matchedExpenseId: { in: expenses.map((e) => e.id) } },
        select: { matchedExpenseId: true },
      })
    ).map((x) => x.matchedExpenseId),
  );
  return {
    accounts,
    unmatched,
    recent,
    candidatePayments: payments,
    candidateExpenses: expenses.filter((e) => !matchedExpenseIds.has(e.id)),
  };
}
