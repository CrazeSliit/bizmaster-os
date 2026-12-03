/**
 * HR tab (16G): management, sales, back office and admin teams from the employee master, with annual leave left
 * and attendance this month. HR and the Owner only, every view is written to the audit log as an HR
 * entry, and no salary, NIC, date of birth or bank field is read at all (HR-S8, HR-S10).
 * Figures are "now", so the period filter doesn't apply to this tab.
 */
import { prisma } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import type { Actor } from "@/server/policies/actor";
import { requireTab } from "@/server/policies/command";
import { loadCalendar } from "@/server/services/calendar";
import { HR_TEAMS, HR_TEAM_LABELS, hrTeam, type ReportTable } from "@/lib/command";
import { dateOnly } from "@/lib/periods";
import { TIME_ZONE } from "@/config/brand";
import { addDaysToKey, isWorkingDay, toDateKey } from "@/lib/workdays";

const keyOf = (d: Date) => d.toISOString().slice(0, 10);
const MONTH_STATUS = ["present", "late"];

export async function people(actor: Actor, now: Date = new Date()) {
  const { user } = await requireTab(actor, "hr");
  const today = toDateKey(now, TIME_ZONE);
  const monthStart = `${today.slice(0, 7)}-01`;
  const [cal, employees] = await Promise.all([
    loadCalendar(),
    prisma.employee.findMany({
      where: { status: { not: "candidate" } },
      orderBy: { fullName: "asc" },
      select: {
        id: true,
        fullName: true,
        jobTitle: true,
        department: true,
        joinDate: true,
        probationEndDate: true,
        status: true,
        user: { select: { salesTeam: { select: { name: true, leadId: true } }, id: true } },
        leaveBalances: {
          where: { year: Number(today.slice(0, 4)), leaveType: { key: "annual" } },
          select: { entitled: true, taken: true },
        },
        leaveRequests: {
          where: { status: "approved", startDate: { lte: dateOnly(today) }, endDate: { gte: dateOnly(today) } },
          select: { id: true },
        },
        attendance: {
          where: { date: { gte: dateOnly(monthStart), lte: dateOnly(today) }, status: { in: MONTH_STATUS } },
          select: { date: true },
        },
      },
    }),
    writeAudit(prisma, {
      actor: user,
      action: "command.hr.view",
      entityType: "Dashboard",
      entityId: "hr",
      sensitivity: "hr",
    }),
  ]);
  const workingFrom = (start: string) => {
    let n = 0;
    for (let k = start > monthStart ? start : monthStart; k <= today; k = addDaysToKey(k, 1))
      if (isWorkingDay(k, cal)) n++;
    return n;
  };
  const rows = employees.map((e) => {
    const team = e.user?.salesTeam ?? null;
    const balance = e.leaveBalances[0];
    const exited = e.status === "exited";
    const status = exited
      ? "Exited"
      : e.leaveRequests.length
        ? "On leave"
        : e.status === "notice"
          ? "On notice"
          : e.status === "onboarding"
            ? "Onboarding"
            : e.probationEndDate && keyOf(e.probationEndDate) >= today
              ? "Probation"
              : "Active";
    return {
      id: e.id,
      team: hrTeam(!!team, e.department),
      name: e.fullName,
      role: team && team.leadId === e.user?.id ? `${e.jobTitle} (team lead)` : e.jobTitle,
      unit: team?.name ?? e.department,
      joined: keyOf(e.joinDate),
      leaveLeft: balance ? balance.entitled.minus(balance.taken).toString() : null,
      present: exited ? null : e.attendance.length,
      workingDays: exited ? null : workingFrom(keyOf(e.joinDate)),
      status,
    };
  });
  return {
    month: today.slice(0, 7),
    teams: HR_TEAMS.map((key) => {
      const members = rows.filter((r) => r.team === key);
      return {
        key,
        label: HR_TEAM_LABELS[key],
        headcount: members.filter((m) => m.status !== "Exited").length,
        members,
      };
    }),
  };
}

export type People = Awaited<ReturnType<typeof people>>;

export function peopleTables(p: People): ReportTable[] {
  return p.teams.map((t) => ({
    key: t.key,
    title: `${t.label} (${t.headcount} ${t.headcount === 1 ? "person" : "people"})`,
    columns: [
      { label: "Name" },
      { label: "Role" },
      { label: "Unit" },
      { label: "Joined" },
      { label: "Annual leave left", align: "right" as const },
      { label: "Attendance this month", align: "right" as const },
      { label: "Status" },
    ],
    rows: t.members.map((m) => [
      m.name,
      m.role,
      m.unit,
      m.joined,
      m.leaveLeft ?? "—",
      m.present === null ? "—" : `${m.present} of ${m.workingDays}`,
      m.status,
    ]),
  }));
}
