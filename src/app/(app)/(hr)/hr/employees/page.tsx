import type { Metadata } from "next";
import Link from "next/link";
import { getRoute } from "@/config/modules";
import { requirePage } from "@/server/auth/next";
import { employeeOptions, listEmployees } from "@/server/services/hr/employees";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState } from "@/components/shared/empty-state";
import { Disclosure } from "@/components/shared/disclosure";
import { LinkTabs } from "@/components/shared/link-tabs";
import { Card, TableWrap, td, th } from "@/components/ui/card";
import { Field, Input } from "@/components/ui/form";
import { Button } from "@/components/ui/button";
import { StatusBadge, type Tone } from "@/components/ui/status";
import { formatDate } from "@/lib/dates";
import { EmployeeForm } from "../forms";

export const metadata: Metadata = { title: getRoute("hr.employees").route.label };

const STATUS: Record<string, { label: string; tone: Tone }> = {
  candidate: { label: "Candidate", tone: "neutral" },
  onboarding: { label: "Onboarding", tone: "info" },
  active: { label: "Active", tone: "success" },
  notice: { label: "Serving notice", tone: "warning" },
  exited: { label: "Left", tone: "neutral" },
};

export default async function EmployeesPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string; q?: string }>;
}) {
  const actor = await requirePage("app", "hr.employees");
  const sp = await searchParams;
  const view = sp.view === "exited" ? "exited" : sp.view === "all" ? "all" : "current";
  const full = actor.access.hr === "full";
  const [rows, options] = await Promise.all([
    listEmployees(actor, { view, q: sp.q }),
    full ? employeeOptions(actor) : Promise.resolve(null),
  ]);
  const { route } = getRoute("hr.employees");
  return (
    <>
      <PageHeader eyebrow="People · Ch.07" title={route.label} description={route.purpose} icon="users" accent="hr" />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        {options && (
          <Disclosure title="Add an employee" icon="plus">
            <p className="mb-4 text-sm text-muted-foreground">
              The onboarding checklist (before day 1, day 1, week 1) becomes tasks with owners and due dates (HR-S1).
            </p>
            <EmployeeForm managers={options.employees} users={options.users} />
          </Disclosure>
        )}
        <LinkTabs
          label="Employee views"
          current={view}
          items={[
            { key: "current", label: "Current", href: "/hr/employees" },
            { key: "exited", label: "Left", href: "/hr/employees?view=exited" },
            { key: "all", label: "All", href: "/hr/employees?view=all" },
          ]}
        />
        <form method="get" className="flex flex-wrap items-end gap-3" aria-label="Search employees">
          <input type="hidden" name="view" value={view} />
          <Field label="Search" htmlFor="q" className="min-w-56 flex-1">
            <Input id="q" name="q" defaultValue={sp.q} placeholder="Name, EMP number or department" />
          </Field>
          <Button type="submit" variant="outline">
            Search
          </Button>
        </form>
        {rows.length === 0 ? (
          <EmptyState icon="users" title={route.emptyState.title} nextAction={route.emptyState.nextAction} />
        ) : (
          <Card>
            <TableWrap label="Employees">
              <thead>
                <tr>
                  <th className={th}>Employee</th>
                  <th className={th}>Role</th>
                  <th className={th}>Manager</th>
                  <th className={th}>Joined</th>
                  <th className={th}>Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((e) => (
                  <tr key={e.id}>
                    <td className={td}>
                      <Link href={`/hr/employees/${e.id}`} className="font-medium hover:underline">
                        {e.fullName}
                      </Link>
                      <span className="block text-xs text-muted-foreground">{e.empNo}</span>
                    </td>
                    <td className={td}>
                      {e.jobTitle}
                      <span className="block text-xs text-muted-foreground">{e.department}</span>
                    </td>
                    <td className={td}>{e.manager ?? "—"}</td>
                    <td className={`${td} whitespace-nowrap`}>{formatDate(e.joinDate, "UTC")}</td>
                    <td className={td}>
                      <StatusBadge tone={STATUS[e.status].tone}>{STATUS[e.status].label}</StatusBadge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </TableWrap>
          </Card>
        )}
      </div>
    </>
  );
}
