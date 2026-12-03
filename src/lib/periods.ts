/**
 * Reporting periods in Asia/Colombo (rule 17.4). A period is half-open
 * [from, to) — both as instants (for timestamp columns) and as calendar date
 * keys (for @db.Date columns, stored as UTC midnight).
 */
import { TIME_ZONE } from "@/config/brand";
import { addDaysToKey, atLocalTime, isoWeekday, toDateKey } from "@/lib/workdays";

export type PeriodKind = "day" | "week" | "month" | "quarter" | "year";

export interface Period {
  kind: PeriodKind;
  /** e.g. 2026-11-28 · 2026-W48 · 2026-11 · 2026-Q4 · 2026 */
  key: string;
  label: string;
  fromKey: string;
  /** Exclusive. */
  toKey: string;
  from: Date;
  to: Date;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A date key (YYYY-MM-DD) as the UTC-midnight Date that @db.Date columns hold. */
export const dateOnly = (key: string) => new Date(`${key}T00:00:00Z`);

function addMonthsToKey(key: string, months: number): string {
  const [y, m] = key.split("-").map(Number);
  const total = y * 12 + (m - 1) + months;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, "0")}-01`;
}

/** ISO week-numbering year and week of a date key. */
function isoWeek(key: string): { year: number; week: number } {
  const thursday = addDaysToKey(key, 4 - isoWeekday(key));
  const year = Number(thursday.slice(0, 4));
  const jan1 = dateOnly(`${year}-01-01`).getTime();
  return { year, week: Math.floor((dateOnly(thursday).getTime() - jan1) / 86400_000 / 7) + 1 };
}

function build(kind: PeriodKind, key: string, label: string, fromKey: string, toKey: string, timeZone: string): Period {
  return {
    kind,
    key,
    label,
    fromKey,
    toKey,
    from: atLocalTime(fromKey, "00:00", timeZone),
    to: atLocalTime(toKey, "00:00", timeZone),
  };
}

/** The period of `kind` that contains `instant` (Colombo calendar). */
export function periodContaining(kind: PeriodKind, instant: Date, timeZone: string = TIME_ZONE): Period {
  const day = toDateKey(instant, timeZone);
  const [y, m] = day.split("-").map(Number);
  switch (kind) {
    case "day":
      return build("day", day, day, day, addDaysToKey(day, 1), timeZone);
    case "week": {
      const monday = addDaysToKey(day, 1 - isoWeekday(day));
      const w = isoWeek(day);
      return build(
        "week",
        `${w.year}-W${String(w.week).padStart(2, "0")}`,
        `Week ${w.week}, ${w.year}`,
        monday,
        addDaysToKey(monday, 7),
        timeZone,
      );
    }
    case "month": {
      const start = `${y}-${String(m).padStart(2, "0")}-01`;
      return build("month", start.slice(0, 7), `${MONTHS[m - 1]} ${y}`, start, addMonthsToKey(start, 1), timeZone);
    }
    case "quarter": {
      const q = Math.floor((m - 1) / 3) + 1;
      const start = `${y}-${String((q - 1) * 3 + 1).padStart(2, "0")}-01`;
      return build("quarter", `${y}-Q${q}`, `Q${q} ${y}`, start, addMonthsToKey(start, 3), timeZone);
    }
    case "year":
      return build("year", String(y), String(y), `${y}-01-01`, `${y + 1}-01-01`, timeZone);
  }
}

/** Parse a period key back into its period ("2026-11", "2026-Q4", "2026", "2026-W48", "2026-11-28"). */
export function periodFromKey(key: string, timeZone: string = TIME_ZONE): Period {
  let m: RegExpExecArray | null;
  if ((m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key)))
    return periodContaining("day", atLocalTime(key, "12:00", timeZone), timeZone);
  if ((m = /^(\d{4})-(\d{2})$/.exec(key)) && Number(m[2]) >= 1 && Number(m[2]) <= 12)
    return periodContaining("month", atLocalTime(`${key}-15`, "12:00", timeZone), timeZone);
  if ((m = /^(\d{4})-Q([1-4])$/.exec(key)))
    return periodContaining(
      "quarter",
      atLocalTime(`${m[1]}-${String((Number(m[2]) - 1) * 3 + 2).padStart(2, "0")}-15`, "12:00", timeZone),
      timeZone,
    );
  if ((m = /^(\d{4})$/.exec(key)))
    return periodContaining("year", atLocalTime(`${key}-06-15`, "12:00", timeZone), timeZone);
  if ((m = /^(\d{4})-W(\d{2})$/.exec(key))) {
    // Monday of ISO week 1 is the Monday of the week containing 4 January.
    const jan4 = `${m[1]}-01-04`;
    const monday = addDaysToKey(addDaysToKey(jan4, 1 - isoWeekday(jan4)), (Number(m[2]) - 1) * 7);
    return periodContaining("week", atLocalTime(monday, "12:00", timeZone), timeZone);
  }
  throw new Error(`Invalid period key "${key}"`);
}

/** The period before / after this one. */
export function shiftPeriod(p: Period, steps: number, timeZone: string = TIME_ZONE): Period {
  let cur = p;
  for (let i = 0; i < Math.abs(steps); i++) {
    const probe =
      steps > 0
        ? atLocalTime(cur.toKey, "12:00", timeZone)
        : atLocalTime(addDaysToKey(cur.fromKey, -1), "12:00", timeZone);
    cur = periodContaining(p.kind, probe, timeZone);
  }
  return cur;
}

/** Share of the period already elapsed at `now` (0..1) — for on/off-track goals (MGT-S6). */
export function elapsedShare(p: Period, now: Date): number {
  const total = p.to.getTime() - p.from.getTime();
  return Math.min(1, Math.max(0, (now.getTime() - p.from.getTime()) / total));
}
