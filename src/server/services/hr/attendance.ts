/**
 * Attendance (HR-06): entered by hand or imported from the device's CSV;
 * simple late / absent flags. Late = check-in after the working-day start plus
 * the grace minutes (Settings › hr.payroll); absent = a working day with no
 * record and no approved leave.
 */
import { prisma } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { ValidationError } from "@/server/errors";
import { hasArea, requireArea, requireHuman } from "@/server/policies/access";
import type { Actor } from "@/server/policies/actor";
import { loadCalendar, splitCsvLine } from "@/server/services/calendar";
import { getSetting } from "@/server/services/settings";
import { myEmployee } from "@/server/services/hr/employees";
import { dateOnly } from "@/lib/periods";
import { addDaysToKey, isWorkingDay } from "@/lib/workdays";

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
export const MAX_ATTENDANCE_BYTES = 1024 * 1024;

function minutes(hhmm: string) {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

export async function statusFor(checkIn: string | null): Promise<"present" | "late" | "absent"> {
  if (!checkIn) return "absent";
  const [cal, s] = await Promise.all([loadCalendar(), getSetting(prisma, "hr.payroll")]);
  return minutes(checkIn) > minutes(cal.dayStart) + s.lateAfterMinutes ? "late" : "present";
}

export async function recordAttendance(
  actor: Actor,
  input: { employeeId: string; date: string; checkIn?: string; checkOut?: string },
) {
  const ctx = {
    action: "attendance.record",
    entityType: "Attendance",
    entityId: input.employeeId,
    sensitivity: "hr" as const,
  };
  await requireHuman(actor, ctx);
  await requireArea(actor, "hr", "full", ctx);
  if (!DATE.test(input.date)) throw new ValidationError("Pick the date.", { date: "Invalid" });
  if (input.checkIn && !TIME.test(input.checkIn))
    throw new ValidationError("Check-in as HH:mm.", { checkIn: "Invalid" });
  if (input.checkOut && !TIME.test(input.checkOut))
    throw new ValidationError("Check-out as HH:mm.", { checkOut: "Invalid" });
  if (input.checkIn && input.checkOut && input.checkOut < input.checkIn)
    throw new ValidationError("Check-out is before check-in.", { checkOut: "Invalid" });
  const status = await statusFor(input.checkIn ?? null);
  return prisma.$transaction(async (tx) => {
    const existing = await tx.attendance.findFirst({
      where: { employeeId: input.employeeId, date: dateOnly(input.date) },
    });
    const data = { checkIn: input.checkIn || null, checkOut: input.checkOut || null, status, source: "manual" };
    const row = existing
      ? await tx.attendance.update({ where: { id: existing.id }, data })
      : await tx.attendance.create({ data: { employeeId: input.employeeId, date: dateOnly(input.date), ...data } });
    await writeAudit(tx, {
      actor,
      action: "attendance.record",
      entityType: "Attendance",
      entityId: row.id,
      sensitivity: "hr",
      meta: { date: input.date, status },
    });
    return row;
  });
}

/** CSV columns: `emp_no,date,check_in,check_out` (date YYYY-MM-DD, times HH:mm). All-or-nothing (P-6). */
export async function importAttendanceCsv(actor: Actor, csv: string) {
  const ctx = { action: "attendance.import", entityType: "Attendance", sensitivity: "hr" as const };
  await requireHuman(actor, ctx);
  await requireArea(actor, "hr", "full", ctx);
  if (Buffer.byteLength(csv) > MAX_ATTENDANCE_BYTES)
    throw new ValidationError("The file is larger than 1 MB — split it by month.");
  const lines = csv
    .replace(/^﻿/, "")
    .split(/\r?\n/)
    .filter((l) => l.trim());
  const header = splitCsvLine(lines[0] ?? "").map((h) => h.toLowerCase().replace(/\s+/g, "_"));
  const idx = {
    emp: header.indexOf("emp_no"),
    date: header.indexOf("date"),
    in: header.indexOf("check_in"),
    out: header.indexOf("check_out"),
  };
  if (idx.emp < 0 || idx.date < 0) throw new ValidationError("The header must have emp_no, date, check_in, check_out.");
  const employees = new Map(
    (await prisma.employee.findMany({ select: { id: true, empNo: true } })).map((e) => [e.empNo.toUpperCase(), e.id]),
  );
  const [cal, s] = await Promise.all([loadCalendar(), getSetting(prisma, "hr.payroll")]);
  const errors: { line: number; message: string }[] = [];
  const rows: { employeeId: string; date: string; checkIn: string | null; checkOut: string | null; status: string }[] =
    [];
  lines.slice(1).forEach((line, i) => {
    const c = splitCsvLine(line);
    const employeeId = employees.get((c[idx.emp] ?? "").toUpperCase());
    const date = c[idx.date] ?? "";
    const checkIn = idx.in >= 0 && c[idx.in] ? c[idx.in] : null;
    const checkOut = idx.out >= 0 && c[idx.out] ? c[idx.out] : null;
    if (!employeeId) errors.push({ line: i + 2, message: `Unknown employee number "${c[idx.emp] ?? ""}".` });
    else if (!DATE.test(date)) errors.push({ line: i + 2, message: `Date "${date}" is not YYYY-MM-DD.` });
    else if ((checkIn && !TIME.test(checkIn)) || (checkOut && !TIME.test(checkOut)))
      errors.push({ line: i + 2, message: "Times must be HH:mm." });
    else
      rows.push({
        employeeId,
        date,
        checkIn,
        checkOut,
        status: !checkIn
          ? "absent"
          : minutes(checkIn) > minutes(cal.dayStart) + s.lateAfterMinutes
            ? "late"
            : "present",
      });
  });
  if (errors.length) return { imported: 0, errors };
  await prisma.$transaction(async (tx) => {
    for (const r of rows) {
      await tx.attendance.deleteMany({ where: { employeeId: r.employeeId, date: dateOnly(r.date) } });
      await tx.attendance.create({
        data: {
          employeeId: r.employeeId,
          date: dateOnly(r.date),
          checkIn: r.checkIn,
          checkOut: r.checkOut,
          status: r.status,
          source: "csv",
        },
      });
    }
    await writeAudit(tx, {
      actor,
      action: "attendance.import",
      entityType: "Attendance",
      sensitivity: "hr",
      meta: { rows: rows.length },
    });
  });
  return { imported: rows.length, errors };
}

/** A month: per person, per working day — present / late / absent / leave / holiday. */
export async function attendanceMonth(actor: Actor, month: string) {
  const user = await requireHuman(actor, { action: "attendance.view", entityType: "Attendance", sensitivity: "hr" });
  if (!/^\d{4}-\d{2}$/.test(month)) throw new ValidationError("Use YYYY-MM.");
  const hr = hasArea(user, "hr", "limited");
  const me = await myEmployee(user);
  const cal = await loadCalendar();
  const first = `${month}-01`;
  const days: string[] = [];
  for (let k = first; k.startsWith(month); k = addDaysToKey(k, 1)) days.push(k);
  const employees = await prisma.employee.findMany({
    where: { ...(hr ? {} : { id: me?.id ?? "-" }), status: { not: "exited" } },
    orderBy: { fullName: "asc" },
  });
  const [records, leave] = await Promise.all([
    prisma.attendance.findMany({
      where: {
        employeeId: { in: employees.map((e) => e.id) },
        date: { gte: dateOnly(first), lte: dateOnly(days[days.length - 1]) },
      },
    }),
    prisma.leaveRequest.findMany({
      where: {
        employeeId: { in: employees.map((e) => e.id) },
        status: "approved",
        startDate: { lte: dateOnly(days[days.length - 1]) },
        endDate: { gte: dateOnly(first) },
      },
    }),
  ]);
  const today = new Date().toISOString().slice(0, 10);
  return {
    days: days.map((d) => ({ key: d, working: isWorkingDay(d, cal) })),
    rows: employees.map((e) => {
      const cells = days.map((d) => {
        if (!isWorkingDay(d, cal)) return "holiday";
        if (
          leave.some(
            (l) =>
              l.employeeId === e.id &&
              l.startDate.toISOString().slice(0, 10) <= d &&
              l.endDate.toISOString().slice(0, 10) >= d,
          )
        )
          return "leave";
        const r = records.find((x) => x.employeeId === e.id && x.date.toISOString().slice(0, 10) === d);
        if (r) return r.status;
        return d < today && d >= e.joinDate.toISOString().slice(0, 10) ? "absent" : "";
      });
      return {
        id: e.id,
        name: e.fullName,
        empNo: e.empNo,
        cells,
        late: cells.filter((c) => c === "late").length,
        absent: cells.filter((c) => c === "absent").length,
      };
    }),
  };
}
