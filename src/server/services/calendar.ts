/**
 * Working-day calendar data (5.4): the working week setting + the holiday
 * table, turned into the pure `WorkCalendar` used by src/lib/workdays.ts.
 * Holidays are admin-maintained, with a yearly CSV import.
 */
import { Prisma, type HolidayKind } from "@prisma/client";
import { z } from "zod";
import { prisma, type Db } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { NotFoundError, ValidationError } from "@/server/errors";
import { requireArea } from "@/server/policies/access";
import type { Actor } from "@/server/policies/actor";
import { getSetting } from "@/server/services/settings";
import { TIME_ZONE } from "@/config/brand";
import type { WorkCalendar } from "@/lib/workdays";
import { KEY, POLICY, TAG } from "@/server/cache/keys";
import { cached } from "@/server/cache/memory";
import { ensureCacheSync, signalConfigChanged } from "@/server/cache/signals";

/**
 * The working calendar. Read by most services and every job, so on the shared client it is
 * cache-first (E-51) and invalidated by holiday and working-week changes; inside a transaction it
 * is read from the database. Callers must treat the result as read-only.
 */
export async function loadCalendar(db: Db = prisma): Promise<WorkCalendar> {
  if (db !== prisma) return readCalendar(db);
  ensureCacheSync();
  return cached(KEY.calendar(), POLICY.calendar, () => readCalendar(prisma));
}

async function readCalendar(db: Db): Promise<WorkCalendar> {
  const [week, holidays] = await Promise.all([
    getSetting(db, "calendar.workingWeek"),
    db.holiday.findMany({ select: { date: true } }),
  ]);
  return {
    timeZone: TIME_ZONE,
    workDays: week.workDays,
    dayStart: week.dayStart,
    dayEnd: week.dayEnd,
    saturdayHalfDay: week.saturdayHalfDay,
    saturdayEnd: week.saturdayEnd,
    holidays: new Set(holidays.map((h) => h.date.toISOString().slice(0, 10))),
  };
}

export const HOLIDAY_KINDS = ["public", "bank", "poya", "mercantile"] as const satisfies readonly HolidayKind[];

export const holidayInput = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD"),
  name: z.string().trim().min(2, "Name the holiday").max(120),
  kind: z.enum(HOLIDAY_KINDS),
  verified: z.boolean().default(true),
});
export type HolidayInput = z.input<typeof holidayInput>;

function asDate(key: string): Date {
  const d = new Date(`${key}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== key)
    throw new ValidationError(`Invalid date ${key}`);
  return d;
}

const VIEW = { action: "holiday.view", entityType: "Holiday" };

export async function listHolidays(actor: Actor, year?: number) {
  await requireArea(actor, "admin", "limited", VIEW);
  const where = year
    ? { date: { gte: new Date(Date.UTC(year, 0, 1)), lt: new Date(Date.UTC(year + 1, 0, 1)) } }
    : undefined;
  return prisma.holiday.findMany({ where, orderBy: [{ date: "asc" }, { name: "asc" }] });
}

export async function addHoliday(actor: Actor, input: HolidayInput) {
  await requireArea(actor, "admin", "limited", { action: "holiday.create", entityType: "Holiday" });
  const parsed = holidayInput.safeParse(input);
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0]?.message ?? "Invalid holiday");
  const data = { ...parsed.data, date: asDate(parsed.data.date) };
  return prisma.$transaction(async (tx) => {
    try {
      const h = await tx.holiday.create({ data });
      await writeAudit(tx, { actor, action: "holiday.create", entityType: "Holiday", entityId: h.id, after: h });
      await signalConfigChanged(tx, [TAG.calendar]);
      return h;
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
        throw new ValidationError("That holiday is already on the calendar.");
      }
      throw e;
    }
  });
}

export async function deleteHoliday(actor: Actor, id: string) {
  await requireArea(actor, "admin", "limited", { action: "holiday.delete", entityType: "Holiday", entityId: id });
  return prisma.$transaction(async (tx) => {
    const h = await tx.holiday.findUnique({ where: { id } });
    if (!h) throw new NotFoundError("Holiday not found.");
    await tx.holiday.delete({ where: { id } });
    await writeAudit(tx, { actor, action: "holiday.delete", entityType: "Holiday", entityId: id, before: h });
    await signalConfigChanged(tx, [TAG.calendar]);
  });
}

export interface ImportReport {
  created: number;
  updated: number;
  errors: { line: number; message: string }[];
}

/** Split one CSV line, honouring double-quoted fields. */
export function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      out.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

/**
 * Yearly CSV import (5.4). Header: `date,name,kind[,verified]`.
 * All-or-nothing: if any row is invalid nothing is written (P-6 — clean data first).
 */
export async function importHolidaysCsv(actor: Actor, csv: string): Promise<ImportReport> {
  await requireArea(actor, "admin", "limited", { action: "holiday.import", entityType: "Holiday" });
  const lines = csv.replace(/^﻿/, "").split(/\r?\n/);
  const header = splitCsvLine(lines[0] ?? "").map((h) => h.toLowerCase());
  const idx = { date: header.indexOf("date"), name: header.indexOf("name"), kind: header.indexOf("kind") };
  const verifiedIdx = header.indexOf("verified");
  if (idx.date < 0 || idx.name < 0 || idx.kind < 0) {
    throw new ValidationError("The first line must be the header: date,name,kind[,verified]");
  }

  const rows: z.output<typeof holidayInput>[] = [];
  const report: ImportReport = { created: 0, updated: 0, errors: [] };
  lines.slice(1).forEach((line, i) => {
    if (!line.trim()) return;
    const cells = splitCsvLine(line);
    const verifiedRaw = verifiedIdx >= 0 ? cells[verifiedIdx]?.toLowerCase() : undefined;
    const parsed = holidayInput.safeParse({
      date: cells[idx.date],
      name: cells[idx.name],
      kind: cells[idx.kind]?.toLowerCase(),
      verified: verifiedRaw === undefined || verifiedRaw === "" ? true : ["true", "yes", "1"].includes(verifiedRaw),
    });
    if (!parsed.success) {
      report.errors.push({ line: i + 2, message: parsed.error.issues[0]?.message ?? "Invalid row" });
      return;
    }
    try {
      asDate(parsed.data.date);
      rows.push(parsed.data);
    } catch (e) {
      report.errors.push({ line: i + 2, message: (e as Error).message });
    }
  });
  if (report.errors.length) return report;
  if (!rows.length) throw new ValidationError("The file has no holiday rows.");

  await prisma.$transaction(async (tx) => {
    for (const row of rows) {
      const date = asDate(row.date);
      const existing = await tx.holiday.findUnique({ where: { date_name: { date, name: row.name } } });
      if (existing) {
        await tx.holiday.update({ where: { id: existing.id }, data: { kind: row.kind, verified: row.verified } });
        report.updated++;
      } else {
        await tx.holiday.create({ data: { ...row, date } });
        report.created++;
      }
    }
    await writeAudit(tx, {
      actor,
      action: "holiday.import",
      entityType: "Holiday",
      meta: { created: report.created, updated: report.updated, rows: rows.length },
    });
    await signalConfigChanged(tx, [TAG.calendar]);
  });
  return report;
}
