/**
 * Period lock (FIN-11 / FIN-S11): once a month is closed, records dated in it
 * cannot change until an Owner reopens the month (reason required, audited).
 */
import type { Db } from "@/server/db";
import { ValidationError } from "@/server/errors";
import { TIME_ZONE } from "@/config/brand";
import { formatInTimeZone } from "date-fns-tz";

/** YYYY-MM of a date-only value (stored as UTC midnight) or an instant (Colombo). */
export function periodOf(date: Date, dateOnly = true): string {
  return dateOnly ? date.toISOString().slice(0, 7) : formatInTimeZone(date, TIME_ZONE, "yyyy-MM");
}

export async function isPeriodClosed(db: Db, period: string): Promise<boolean> {
  const row = await db.monthClose.findUnique({ where: { period }, select: { status: true } });
  return row?.status === "closed";
}

export async function assertPeriodOpen(db: Db, date: Date, dateOnly = true): Promise<void> {
  const period = periodOf(date, dateOnly);
  if (await isPeriodClosed(db, period)) {
    throw new ValidationError(`${period} is closed. Ask an Owner to reopen the month first (FIN-11).`);
  }
}
