import type { Metadata } from "next";
import Link from "next/link";
import { getRoute } from "@/config/modules";
import { requirePage } from "@/server/auth/next";
import { prisma } from "@/server/db";
import { PageHeader } from "@/components/shared/page-header";
import { KpiTile } from "@/components/shared/kpi-tile";
import { Card, CardHeader } from "@/components/ui/card";
import { StatusBadge } from "@/components/ui/status";
import { TIME_ZONE } from "@/config/brand";
import { formatDate } from "@/lib/dates";
import { dateOnly } from "@/lib/periods";
import { addDaysToKey, toDateKey } from "@/lib/workdays";

export const metadata: Metadata = { title: getRoute("hr.home").route.label };

export default async function PeoplePage() {
  const actor = await requirePage("app", "hr.home");
  const today = toDateKey(new Date(), TIME_ZONE);
  const full = actor.access.hr === "full";
  const [headcount, onboarding, leaving, pendingLeave, onLeaveToday, openRoles, lastRun, probation] = await Promise.all(
    [
      prisma.employee.count({ where: { status: { in: ["onboarding", "active", "notice"] } } }),
      prisma.employee.count({ where: { status: "onboarding" } }),
      prisma.employee.findMany({ where: { status: "notice" }, orderBy: { exitDate: "asc" }, take: 10 }),
      prisma.leaveRequest.count({ where: { status: "pending" } }),
      prisma.leaveRequest.findMany({
        where: { status: "approved", startDate: { lte: dateOnly(today) }, endDate: { gte: dateOnly(today) } },
        include: { employee: { select: { fullName: true } }, leaveType: { select: { name: true } } },
      }),
      prisma.recruitment.count({ where: { status: "open" } }),
      prisma.payrollRun.findFirst({ orderBy: { period: "desc" } }),
      prisma.employee.findMany({
        where: {
          status: { in: ["onboarding", "active"] },
          probationEndDate: { gte: dateOnly(today), lte: dateOnly(addDaysToKey(today, 30)) },
        },
        orderBy: { probationEndDate: "asc" },
      }),
    ],
  );
  const { route } = getRoute("hr.home");
  return (
    <>
      <PageHeader eyebrow="People · Ch.07" title={route.label} description={route.purpose} icon="users" accent="hr" />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <KpiTile
            label="Headcount"
            value={headcount}
            hint={`${onboarding} onboarding`}
            href="/hr/employees"
            accent="hr"
          />
          <KpiTile
            label="Leave to approve"
            value={pendingLeave}
            href="/hr/leave?view=approve"
            accent="hr"
            alert={pendingLeave > 0}
          />
          <KpiTile label="Open roles" value={openRoles} href={full ? "/hr/recruitment" : undefined} accent="hr" />
          <KpiTile
            label="Payroll"
            value={lastRun ? lastRun.period : "—"}
            hint={lastRun ? lastRun.status : "No run yet"}
            href="/hr/payroll"
            accent="hr"
          />
        </div>
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <Card>
            <CardHeader title="On leave today" />
            {onLeaveToday.length === 0 ? (
              <p className="text-sm text-muted-foreground">Everyone is in.</p>
            ) : (
              <ul className="flex flex-col gap-1 text-sm">
                {onLeaveToday.map((l) => (
                  <li key={l.id}>
                    {l.employee.fullName} <span className="text-xs text-muted-foreground">{l.leaveType.name}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card>
            <CardHeader title="Leaving" description="Offboarding must finish before exit (HR-10)" />
            {leaving.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nobody is serving notice.</p>
            ) : (
              <ul className="flex flex-col gap-2 text-sm">
                {leaving.map((e) => (
                  <li key={e.id} className="flex justify-between gap-2">
                    <Link href={`/hr/employees/${e.id}`} className="hover:underline">
                      {e.fullName}
                    </Link>
                    <StatusBadge tone="warning">{e.exitDate ? formatDate(e.exitDate, "UTC") : "—"}</StatusBadge>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card>
            <CardHeader title="Probation ending (30 days)" />
            {probation.length === 0 ? (
              <p className="text-sm text-muted-foreground">None.</p>
            ) : (
              <ul className="flex flex-col gap-2 text-sm">
                {probation.map((e) => (
                  <li key={e.id} className="flex justify-between gap-2">
                    <Link href={`/hr/employees/${e.id}`} className="hover:underline">
                      {e.fullName}
                    </Link>
                    <StatusBadge tone="info">{formatDate(e.probationEndDate!, "UTC")}</StatusBadge>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}
