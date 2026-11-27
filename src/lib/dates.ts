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
