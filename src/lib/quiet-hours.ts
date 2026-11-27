/**
 * Quiet hours (5.7): outbound notifications wait until quiet hours end,
 * except `urgent`. Windows may cross midnight (e.g. 21:00 → 07:00).
 */
import { formatInTimeZone, fromZonedTime } from "date-fns-tz";
import { addDaysToKey, assertTime } from "@/lib/workdays";

/**
 * If `now` is inside the quiet window, the instant it ends; otherwise null.
 * A window with start === end is treated as "no quiet hours".
 */
export function quietHoursEnd(now: Date, start: string | null, end: string | null, timeZone: string): Date | null {
  if (!start || !end || start === end) return null;
  assertTime(start);
  assertTime(end);
  const today = formatInTimeZone(now, timeZone, "yyyy-MM-dd");
  const local = formatInTimeZone(now, timeZone, "HH:mm");
  const endOn = (key: string) => fromZonedTime(`${key}T${end}:00`, timeZone);

  if (start < end) {
    // Same-day window, e.g. 12:00–14:00.
    return local >= start && local < end ? endOn(today) : null;
  }
  // Overnight window, e.g. 21:00–07:00.
  if (local >= start) return endOn(addDaysToKey(today, 1));
  if (local < end) return endOn(today);
  return null;
}
