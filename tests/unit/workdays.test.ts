import { describe, expect, it } from "vitest";
import {
  DEFAULT_CALENDAR,
  addBusinessMinutes,
  addDaysToKey,
  addWorkingDays,
  businessMinutesBetween,
  countWorkingDays,
  isWithinWorkingHours,
  isWorkingDay,
  isoWeekday,
  nextWorkingDay,
  previousWorkingDay,
  shiftDueDate,
  standardDayMinutes,
  toDateKey,
  workingDaysBetween,
  workingHoursOn,
  type WorkCalendar,
} from "@/lib/workdays";

/** Colombo is UTC+05:30. 2026-11-27 is a Friday. */
const at = (local: string) => new Date(`${local}+05:30`);
const cal = (over: Partial<WorkCalendar> = {}): WorkCalendar => ({ ...DEFAULT_CALENDAR, ...over });
const withHolidays = (...keys: string[]) => cal({ holidays: new Set(keys) });

describe("5.4 working-day calendar — basics", () => {
  it("knows ISO weekdays", () => {
    expect(isoWeekday("2026-11-27")).toBe(5); // Friday
    expect(isoWeekday("2026-11-29")).toBe(7); // Sunday
    expect(isoWeekday("2026-11-30")).toBe(1); // Monday
  });

  it("uses the Asia/Colombo date of an instant", () => {
    // 20:00 UTC Friday = 01:30 Saturday in Colombo.
    expect(toDateKey(new Date("2026-11-27T20:00:00Z"), "Asia/Colombo")).toBe("2026-11-28");
  });

  it("treats Mon–Fri as working days and weekends as not (default D-04)", () => {
    expect(isWorkingDay("2026-11-27", cal())).toBe(true);
    expect(isWorkingDay("2026-11-28", cal())).toBe(false);
    expect(isWorkingDay("2026-11-29", cal())).toBe(false);
  });

  it("excludes Poya / public holidays", () => {
    expect(isWorkingDay("2026-11-24", withHolidays("2026-11-24"))).toBe(false);
  });

  it("supports the optional Saturday half-day", () => {
    const c = cal({ saturdayHalfDay: true });
    const hours = workingHoursOn("2026-11-28", c);
    expect(hours?.weight).toBe(0.5);
    expect(hours?.end.toISOString()).toBe(at("2026-11-28T13:00:00").toISOString());
  });

  it("finds the next and previous working day across weekends and holidays", () => {
    const c = withHolidays("2026-11-30");
    expect(nextWorkingDay("2026-11-27", c)).toBe("2026-12-01");
    expect(previousWorkingDay("2026-11-30", c)).toBe("2026-11-27");
  });

  it("refuses a calendar without working days instead of looping", () => {
    expect(() => nextWorkingDay("2026-11-27", cal({ workDays: [] }))).toThrow(/No working day/);
  });

  it("rejects a working day that ends before it starts", () => {
    expect(() => standardDayMinutes(cal({ dayStart: "17:00", dayEnd: "09:00" }))).toThrow();
  });

  it("validates times and date keys", () => {
    expect(() => workingHoursOn("2026-11-27", cal({ dayStart: "8:30" }))).toThrow(/HH:mm/);
    expect(() => addDaysToKey("27-11-2026", 1)).toThrow(/Invalid date key/);
  });
});

describe("5.4 'within N working days' deadlines (speed standards, SLAs)", () => {
  it("CRM speed standard: a Friday-evening lead must be contacted by Monday 17:30", () => {
    const due = addWorkingDays(at("2026-11-27T19:00:00"), 1, cal());
    expect(due.toISOString()).toBe(at("2026-11-30T17:30:00").toISOString());
  });

  it("a Friday-morning lead is due Monday at the same time", () => {
    const due = addWorkingDays(at("2026-11-27T10:00:00"), 1, cal());
    expect(due.toISOString()).toBe(at("2026-11-30T10:00:00").toISOString());
  });

  it("skips a Monday holiday", () => {
    const due = addWorkingDays(at("2026-11-27T10:00:00"), 1, withHolidays("2026-11-30"));
    expect(due.toISOString()).toBe(at("2026-12-01T10:00:00").toISOString());
  });

  it("follow-up within 3 working days from Wednesday lands on Monday", () => {
    const due = addWorkingDays(at("2026-11-25T11:00:00"), 3, cal());
    expect(due.toISOString()).toBe(at("2026-11-30T11:00:00").toISOString());
  });

  it("a before-hours start begins at opening", () => {
    const due = addBusinessMinutes(at("2026-11-27T06:00:00"), 60, cal());
    expect(due.toISOString()).toBe(at("2026-11-27T09:30:00").toISOString());
  });

  it("counts the Saturday half-day as business time when enabled", () => {
    const due = addBusinessMinutes(at("2026-11-27T17:00:00"), 60, cal({ saturdayHalfDay: true }));
    expect(due.toISOString()).toBe(at("2026-11-28T09:00:00").toISOString());
  });

  it("zero minutes from inside hours is the same instant", () => {
    const t = at("2026-11-27T10:00:00");
    expect(addBusinessMinutes(t, 0, cal()).toISOString()).toBe(t.toISOString());
  });

  it("rejects negative durations", () => {
    expect(() => addBusinessMinutes(new Date(), -1, cal())).toThrow();
  });
});

describe("5.4 elapsed working time (approval escalation)", () => {
  it("counts only business hours", () => {
    expect(businessMinutesBetween(at("2026-11-27T16:30:00"), at("2026-11-30T09:30:00"), cal())).toBe(120);
  });

  it("is zero for an inverted range", () => {
    expect(businessMinutesBetween(at("2026-11-30T09:30:00"), at("2026-11-27T09:30:00"), cal())).toBe(0);
  });

  it("measures whole working days", () => {
    expect(workingDaysBetween(at("2026-11-23T08:30:00"), at("2026-11-27T17:30:00"), cal())).toBe(5);
  });
});

describe("5.4 leave day counts (HR-05 foundation)", () => {
  it("counts weekdays inclusive, skipping weekend and holidays", () => {
    expect(countWorkingDays("2026-11-23", "2026-11-29", cal())).toBe(5);
    expect(countWorkingDays("2026-11-23", "2026-11-29", withHolidays("2026-11-24"))).toBe(4);
  });

  it("counts a Saturday half-day as 0.5", () => {
    expect(countWorkingDays("2026-11-27", "2026-11-28", cal({ saturdayHalfDay: true }))).toBe(1.5);
  });

  it("rejects an inverted range", () => {
    expect(() => countWorkingDays("2026-11-28", "2026-11-27", cal())).toThrow();
  });
});

describe("5.4 due dates on non-working days", () => {
  it("payments shift to the previous working day, tasks to the next (defaults)", () => {
    const c = withHolidays("2026-11-30");
    expect(shiftDueDate("2026-11-29", "payment", c)).toBe("2026-11-27");
    expect(shiftDueDate("2026-11-29", "task", c)).toBe("2026-12-01");
  });

  it("keeps a working-day due date unchanged", () => {
    expect(shiftDueDate("2026-11-27", "payment", cal())).toBe("2026-11-27");
  });

  it("honours configured directions", () => {
    expect(shiftDueDate("2026-11-29", "payment", cal(), { payment: "next", task: "previous" })).toBe("2026-11-30");
  });
});

describe("working hours check", () => {
  it("is true inside hours and false outside", () => {
    expect(isWithinWorkingHours(at("2026-11-27T12:00:00"), cal())).toBe(true);
    expect(isWithinWorkingHours(at("2026-11-27T18:00:00"), cal())).toBe(false);
    expect(isWithinWorkingHours(at("2026-11-28T12:00:00"), cal())).toBe(false);
  });
});
