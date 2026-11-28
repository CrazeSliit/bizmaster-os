/**
 * Display formatting (Section 12): dates `DD MMM YYYY`, always in Asia/Colombo.
 * Storage is UTC (rule 17.4).
 */
import { formatInTimeZone } from "date-fns-tz";
import { TIME_ZONE } from "@/config/brand";

export function formatDate(instant: Date | string, timeZone: string = TIME_ZONE): string {
  return formatInTimeZone(new Date(instant), timeZone, "dd MMM yyyy");
}

export function formatDateTime(instant: Date | string, timeZone: string = TIME_ZONE): string {
  return formatInTimeZone(new Date(instant), timeZone, "dd MMM yyyy, HH:mm");
}

/** Local calendar year — numbering resets on 1 January Asia/Colombo (5.5). */
export function localYear(instant: Date, timeZone: string = TIME_ZONE): number {
  return Number(formatInTimeZone(instant, timeZone, "yyyy"));
}

/** Local wall-clock "HH:mm". */
export function localTime(instant: Date, timeZone: string = TIME_ZONE): string {
  return formatInTimeZone(instant, timeZone, "HH:mm");
}

/** Value for an <input type="datetime-local"> in Colombo time. */
export function toLocalInput(instant: Date | null | undefined, timeZone: string = TIME_ZONE): string {
  return instant ? formatInTimeZone(instant, timeZone, "yyyy-MM-dd'T'HH:mm") : "";
}

/** "Today" / "Tomorrow" / "3 days" / "Wk 2" relative due label (MGT-07 needs-attention list). */
export function relativeDue(due: Date, now: Date = new Date(), timeZone: string = TIME_ZONE): string {
  const day = (d: Date) => Date.parse(`${formatInTimeZone(d, timeZone, "yyyy-MM-dd")}T00:00:00Z`);
  const diff = Math.round((day(due) - day(now)) / 86400_000);
  if (diff < -1) return `${-diff} days late`;
  if (diff === -1) return "Yesterday";
  if (diff === 0) return "Today";
  if (diff === 1) return "Tomorrow";
  if (diff < 7) return `${diff} days`;
  return `Wk ${Math.floor(diff / 7) + 1}`;
}
