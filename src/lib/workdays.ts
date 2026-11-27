/**
 * Working-day calendar (BUILD_PROMPT 5.4). Pure functions — the calendar
 * (working week + holidays) is passed in, so every rule is testable and the
 * same maths is used for lead speed standards, SLAs, approval escalation,
 * leave counts and due-date shifting.
 *
 * Conventions:
 *   • instants are JS Dates (UTC); local wall-clock maths happens in `timeZone`
 *   • a "date key" is a local calendar date "YYYY-MM-DD"
 *   • 1 working day = the length of a full working day in business time, so a
 *     lead arriving Friday 19:00 with "contact within 1 working day" is due
 *     Monday 17:30, and one arriving Friday 10:00 is due Monday 10:00.
 */
import { formatInTimeZone, fromZonedTime } from "date-fns-tz";

export interface WorkCalendar {
  timeZone: string;
  /** ISO weekdays that are full working days: 1 = Monday … 7 = Sunday. */
  workDays: readonly number[];
  /** "HH:mm" local. */
  dayStart: string;
  dayEnd: string;
  /** Optional Saturday half-day (1.4 default: off). */
  saturdayHalfDay: boolean;
  saturdayEnd: string;
  /** Local date keys that are not working days (public, bank, Poya, mercantile). */
  holidays: ReadonlySet<string>;
}

export const DEFAULT_CALENDAR: WorkCalendar = {
  timeZone: "Asia/Colombo",
  workDays: [1, 2, 3, 4, 5],
  dayStart: "08:30",
  dayEnd: "17:30",
  saturdayHalfDay: false,
  saturdayEnd: "13:00",
  holidays: new Set(),
};

/** Safety bound: a calendar with no working days at all must fail loudly, not loop. */
const MAX_DAYS_SCAN = 366 * 3;

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function assertTime(value: string): void {
  if (!TIME_RE.test(value)) throw new Error(`Invalid time "${value}" — expected HH:mm`);
}

function minutesOf(hhmm: string): number {
  assertTime(hhmm);
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

/** Local calendar date of an instant. */
export function toDateKey(instant: Date, timeZone: string): string {
  return formatInTimeZone(instant, timeZone, "yyyy-MM-dd");
}

export function addDaysToKey(key: string, days: number): string {
  if (!DATE_KEY_RE.test(key)) throw new Error(`Invalid date key "${key}"`);
  const d = new Date(`${key}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** ISO weekday of a date key: 1 = Monday … 7 = Sunday. */
export function isoWeekday(key: string): number {
  const d = new Date(`${key}T00:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
}

/** The instant of a local wall-clock time on a local date. */
export function atLocalTime(key: string, hhmm: string, timeZone: string): Date {
  assertTime(hhmm);
  return fromZonedTime(`${key}T${hhmm}:00`, timeZone);
}

export interface WorkingHours {
  start: Date;
  end: Date;
  /** 1 for a full day, 0.5 for the Saturday half-day. */
  weight: number;
}

/** Business hours on a local date, or null if it is not a working day. */
export function workingHoursOn(key: string, cal: WorkCalendar): WorkingHours | null {
  if (cal.holidays.has(key)) return null;
  const wd = isoWeekday(key);
  if (cal.workDays.includes(wd)) {
    return {
      start: atLocalTime(key, cal.dayStart, cal.timeZone),
      end: atLocalTime(key, cal.dayEnd, cal.timeZone),
      weight: 1,
    };
  }
  if (wd === 6 && cal.saturdayHalfDay) {
    return {
      start: atLocalTime(key, cal.dayStart, cal.timeZone),
      end: atLocalTime(key, cal.saturdayEnd, cal.timeZone),
      weight: 0.5,
    };
  }
  return null;
}

export function isWorkingDay(key: string, cal: WorkCalendar): boolean {
  return workingHoursOn(key, cal) !== null;
}

/** Length of a full working day in minutes (the unit of "1 working day"). */
export function standardDayMinutes(cal: WorkCalendar): number {
  const len = minutesOf(cal.dayEnd) - minutesOf(cal.dayStart);
  if (len <= 0) throw new Error("Working day must end after it starts");
  return len;
}

/** First working date on or after (`direction` = 1) / on or before (-1) `key`. */
export function seekWorkingDay(key: string, cal: WorkCalendar, direction: 1 | -1): string {
  let k = key;
  for (let i = 0; i < MAX_DAYS_SCAN; i++) {
    if (isWorkingDay(k, cal)) return k;
    k = addDaysToKey(k, direction);
  }
  throw new Error("No working day found — check the working-week settings");
}

export const nextWorkingDay = (key: string, cal: WorkCalendar) => seekWorkingDay(addDaysToKey(key, 1), cal, 1);
export const previousWorkingDay = (key: string, cal: WorkCalendar) => seekWorkingDay(addDaysToKey(key, -1), cal, -1);

export type DueDateKind = "payment" | "task";
export type ShiftRule = "previous" | "next";

/**
 * Due dates that fall on a non-working day (5.4): payments shift to the
 * previous working day (pay before the deadline), tasks to the next one.
 * Both directions are configurable in Settings.
 */
export function shiftDueDate(
  key: string,
  kind: DueDateKind,
  cal: WorkCalendar,
  rules: Record<DueDateKind, ShiftRule> = { payment: "previous", task: "next" },
): string {
  return seekWorkingDay(key, cal, rules[kind] === "previous" ? -1 : 1);
}

/**
 * Add business time. Time outside working hours does not count: a start
 * outside hours begins at the next opening.
 */
export function addBusinessMinutes(from: Date, minutes: number, cal: WorkCalendar): Date {
  if (minutes < 0) throw new Error("addBusinessMinutes expects a non-negative duration");
  let key = toDateKey(from, cal.timeZone);
  let cursor = from;
  let remaining = minutes;
  for (let i = 0; i < MAX_DAYS_SCAN; i++) {
    const hours = workingHoursOn(key, cal);
    if (hours && cursor < hours.end) {
      const start = cursor > hours.start ? cursor : hours.start;
      const available = (hours.end.getTime() - start.getTime()) / 60_000;
      if (remaining <= available) return new Date(start.getTime() + remaining * 60_000);
      remaining -= available;
    }
    key = addDaysToKey(key, 1);
    cursor = atLocalTime(key, "00:00", cal.timeZone);
  }
  throw new Error("No working time found — check the working-week settings");
}

/** "Within N working days" deadline (speed standards, SLAs, escalation). */
export function addWorkingDays(from: Date, days: number, cal: WorkCalendar): Date {
  return addBusinessMinutes(from, days * standardDayMinutes(cal), cal);
}

/** Business minutes elapsed between two instants (0 if `to` ≤ `from`). */
export function businessMinutesBetween(from: Date, to: Date, cal: WorkCalendar): number {
  if (to <= from) return 0;
  let key = toDateKey(from, cal.timeZone);
  const lastKey = toDateKey(to, cal.timeZone);
  let total = 0;
  for (let i = 0; i < MAX_DAYS_SCAN * 10; i++) {
    const hours = workingHoursOn(key, cal);
    if (hours) {
      const s = Math.max(hours.start.getTime(), from.getTime());
      const e = Math.min(hours.end.getTime(), to.getTime());
      if (e > s) total += (e - s) / 60_000;
    }
    if (key === lastKey) return total;
    key = addDaysToKey(key, 1);
  }
  throw new Error("Range too long for businessMinutesBetween");
}

/** Working days elapsed, as a fraction of full working days. */
export function workingDaysBetween(from: Date, to: Date, cal: WorkCalendar): number {
  return businessMinutesBetween(from, to, cal) / standardDayMinutes(cal);
}

/**
 * Number of working days in an inclusive local date range — leave day counts
 * (HR-05). Saturday half-days count 0.5; holidays and weekends count 0.
 */
export function countWorkingDays(fromKey: string, toKey: string, cal: WorkCalendar): number {
  if (toKey < fromKey) throw new Error("Range end is before its start");
  let n = 0;
  let k = fromKey;
  for (let i = 0; i < MAX_DAYS_SCAN * 10; i++) {
    n += workingHoursOn(k, cal)?.weight ?? 0;
    if (k === toKey) return n;
    k = addDaysToKey(k, 1);
  }
  throw new Error("Range too long for countWorkingDays");
}

/** True if `instant` falls inside business hours. */
export function isWithinWorkingHours(instant: Date, cal: WorkCalendar): boolean {
  const hours = workingHoursOn(toDateKey(instant, cal.timeZone), cal);
  return !!hours && instant >= hours.start && instant < hours.end;
}
