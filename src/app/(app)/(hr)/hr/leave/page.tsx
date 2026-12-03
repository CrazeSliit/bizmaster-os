import type { Metadata } from "next";
import { getRoute } from "@/config/modules";
import { requirePage } from "@/server/auth/next";
import { leaveOverview } from "@/server/services/hr/leave";
import { employeeOptions } from "@/server/services/hr/employees";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState } from "@/components/shared/empty-state";
import { Card, CardHeader } from "@/components/ui/card";
import { Callout, StatusBadge, type Tone } from "@/components/ui/status";
import { TIME_ZONE } from "@/config/brand";
import { formatDate } from "@/lib/dates";
import { toDateKey } from "@/lib/workdays";
import { CancelLeaveButton, LeaveDecisionForm, LeaveRequestForm } from "../forms";

export const metadata: Metadata = { title: getRoute("hr.leave").route.label };

const TONE: Record<string, Tone> = { pending: "info", approved: "success", rejected: "danger", cancelled: "neutral" };

export default async function LeavePage({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const actor = await requirePage("app", "hr.leave");
  const sp = await searchParams;
  const month = sp.month && /^\d{4}-\d{2}$/.test(sp.month) ? sp.month : toDateKey(new Date(), TIME_ZONE).slice(0, 7);
  const [o, options] = await Promise.all([
    leaveOverview(actor, month),
    actor.access.hr === "full" ? employeeOptions(actor) : Promise.resolve(null),
  ]);
  const { route } = getRoute("hr.leave");
  const types = o.types.map((t) => ({ id: t.id, name: `${t.name}${t.paid ? "" : " (unpaid)"}` }));

  return (
    <>
      <PageHeader
        eyebrow="People · Ch.07"
        title={route.label}
        description={route.purpose}
        icon="calendar-days"
        accent="hr"
      />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        {!o.own && !options && (
          <Callout tone="info">You don&apos;t have an employee record yet — HR links it to your account.</Callout>
        )}
        {(o.own || options) && (
          <Card>
            <CardHeader
              title="Request leave"
              description="Weekends and holidays don't count; overlapping requests are refused; over the balance only as no-pay (HR-S3)"
            />
            <LeaveRequestForm types={types} employees={options?.employees} />
          </Card>
        )}
        {o.balances.length > 0 && (
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {o.balances.map((b) => (
              <Card key={b.id} className="p-4">
                <p className="text-xs text-muted-foreground">{b.leaveType.name}</p>
                <p className="text-xl font-semibold tabular-nums">{b.entitled.minus(b.taken).toString()}</p>
                <p className="text-xs text-muted-foreground">of {b.entitled.toString()} days left</p>
              </Card>
            ))}
          </div>
        )}
        {o.toApprove.length > 0 && (
          <Card id="approve">
            <CardHeader title={`To approve (${o.toApprove.length})`} />
            <ul className="flex flex-col gap-4">
              {o.toApprove.map((r) => (
                <li key={r.id} className="flex flex-col gap-2 border-l-2 border-border pl-3 text-sm">
                  <span>
                    <span className="font-medium">{r.employee.fullName}</span> · {r.leaveType.name}{" "}
                    {formatDate(r.startDate, "UTC")}
                    {r.endDate.getTime() !== r.startDate.getTime() ? ` → ${formatDate(r.endDate, "UTC")}` : ""} ·{" "}
                    {r.days.toString()} day(s)
                    {r.noPay ? " · no-pay" : ""}
                    {r.reason ? ` · ${r.reason}` : ""}
                  </span>
                  <LeaveDecisionForm id={r.id} version={r.version} />
                </li>
              ))}
            </ul>
          </Card>
        )}
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader title="My requests" />
            {o.mine.length === 0 ? (
              <p className="text-sm text-muted-foreground">No leave requested.</p>
            ) : (
              <ul className="flex flex-col gap-2 text-sm">
                {o.mine.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center justify-between gap-2">
                    <span>
                      {r.leaveType.name} {formatDate(r.startDate, "UTC")}
                      {r.endDate.getTime() !== r.startDate.getTime() ? ` → ${formatDate(r.endDate, "UTC")}` : ""} ·{" "}
                      {r.days.toString()} d{r.noPay ? " · no-pay" : ""}
                      {r.decisionNote && <span className="block text-xs text-muted-foreground">{r.decisionNote}</span>}
                    </span>
                    <span className="flex items-center gap-2">
                      <StatusBadge tone={TONE[r.status] ?? "neutral"}>{r.status}</StatusBadge>
                      {(r.status === "pending" || r.status === "approved") && <CancelLeaveButton id={r.id} />}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card>
            <CardHeader title={`Team calendar — ${month}`} description="Approved leave" />
            <form method="get" className="mb-3 flex items-end gap-2" aria-label="Choose month">
              <input
                type="month"
                name="month"
                defaultValue={month}
                aria-label="Month"
                className="rounded-xl border border-border bg-background px-3 py-2 text-sm"
              />
              <button type="submit" className="rounded-xl border border-border px-3 py-2 text-sm hover:bg-muted">
                Show
              </button>
            </form>
            {o.calendar.length === 0 ? (
              <EmptyState
                icon="calendar-days"
                title="Nobody is on leave this month."
                nextAction="Approved leave shows here."
              />
            ) : (
              <ul className="flex flex-col gap-1 text-sm">
                {o.calendar.map((r) => (
                  <li key={r.id}>
                    {formatDate(r.startDate, "UTC")}
                    {r.endDate.getTime() !== r.startDate.getTime() ? ` → ${formatDate(r.endDate, "UTC")}` : ""} ·{" "}
                    {r.employee.fullName} <span className="text-xs text-muted-foreground">{r.leaveType.name}</span>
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
