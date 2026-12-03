import type { Metadata } from "next";
import { getRoute } from "@/config/modules";
import { requirePage } from "@/server/auth/next";
import { attendanceMonth } from "@/server/services/hr/attendance";
import { employeeOptions } from "@/server/services/hr/employees";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState } from "@/components/shared/empty-state";
import { Card, CardHeader } from "@/components/ui/card";
import { TIME_ZONE } from "@/config/brand";
import { cn } from "@/lib/utils";
import { toDateKey } from "@/lib/workdays";
import { AttendanceForms } from "../forms";

export const metadata: Metadata = { title: getRoute("hr.attendance").route.label };

const CELL: Record<string, { mark: string; cls: string; label: string }> = {
  present: { mark: "✓", cls: "text-foreground", label: "present" },
  late: { mark: "L", cls: "font-semibold text-foreground", label: "late" },
  absent: { mark: "A", cls: "font-semibold text-foreground", label: "absent" },
  leave: { mark: "·", cls: "text-muted-foreground", label: "on leave" },
  holiday: { mark: "", cls: "bg-muted", label: "weekend or holiday" },
  "": { mark: "", cls: "", label: "" },
};

export default async function AttendancePage({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const actor = await requirePage("app", "hr.attendance");
  const sp = await searchParams;
  const today = toDateKey(new Date(), TIME_ZONE);
  const month = sp.month && /^\d{4}-\d{2}$/.test(sp.month) ? sp.month : today.slice(0, 7);
  const [m, options] = await Promise.all([
    attendanceMonth(actor, month),
    actor.access.hr === "full" ? employeeOptions(actor) : Promise.resolve(null),
  ]);
  const { route } = getRoute("hr.attendance");
  return (
    <>
      <PageHeader eyebrow="People · Ch.07" title={route.label} description={route.purpose} icon="clock" accent="hr" />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        {options && (
          <Card>
            <CardHeader
              title="Record or import"
              description="Late = check-in after the working day starts plus the grace minutes (Settings)"
            />
            <AttendanceForms employees={options.employees} today={today} />
          </Card>
        )}
        <form method="get" className="flex items-end gap-2" aria-label="Choose month">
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
        {m.rows.length === 0 ? (
          <EmptyState icon="clock" title={route.emptyState.title} nextAction={route.emptyState.nextAction} />
        ) : (
          <Card>
            <CardHeader
              title={month}
              description="✓ present · L late · A absent · · on leave · shaded = weekend or holiday"
            />
            <div className="overflow-x-auto">
              <table className="text-xs">
                <thead>
                  <tr>
                    <th className="sticky left-0 bg-card px-2 py-1 text-left font-medium">Person</th>
                    {m.days.map((d) => (
                      <th
                        key={d.key}
                        className={cn(
                          "w-6 px-0.5 py-1 text-center font-normal text-muted-foreground tabular-nums",
                          !d.working && "bg-muted",
                        )}
                      >
                        {Number(d.key.slice(8))}
                      </th>
                    ))}
                    <th className="px-2 py-1 font-medium">Late</th>
                    <th className="px-2 py-1 font-medium">Absent</th>
                  </tr>
                </thead>
                <tbody>
                  {m.rows.map((r) => (
                    <tr key={r.id} className="border-t border-border">
                      <td className="sticky left-0 bg-card px-2 py-1 whitespace-nowrap">{r.name}</td>
                      {r.cells.map((c, i) => (
                        <td key={i} className={cn("px-0.5 py-1 text-center", CELL[c]?.cls)} title={CELL[c]?.label}>
                          {CELL[c]?.mark}
                        </td>
                      ))}
                      <td className="px-2 py-1 text-center tabular-nums">{r.late}</td>
                      <td className="px-2 py-1 text-center tabular-nums">{r.absent}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        )}
      </div>
    </>
  );
}
