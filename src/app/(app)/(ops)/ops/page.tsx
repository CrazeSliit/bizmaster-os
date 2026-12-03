import type { Metadata } from "next";
import Link from "next/link";
import { getRoute } from "@/config/modules";
import { requirePage } from "@/server/auth/next";
import { prisma } from "@/server/db";
import { listProjects, STAGE_LABELS, workload } from "@/server/services/ops/projects";
import { listTickets } from "@/server/services/ops/support";
import { listHealthChecks } from "@/server/services/ops/clients";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState } from "@/components/shared/empty-state";
import { KpiTile } from "@/components/shared/kpi-tile";
import { Card, CardHeader, TableWrap, td, th } from "@/components/ui/card";
import { StatusBadge } from "@/components/ui/status";
import { TIME_ZONE } from "@/config/brand";
import { formatDate } from "@/lib/dates";
import { dateOnly } from "@/lib/periods";
import { toDateKey } from "@/lib/workdays";

export const metadata: Metadata = { title: getRoute("ops.home").route.label };

export default async function OpsPage() {
  const actor = await requirePage("app", "ops.home");
  const full = actor.access.projects === "full";
  const now = new Date();
  const [projects, tickets, checks, load] = await Promise.all([
    listProjects(actor),
    listTickets(actor),
    listHealthChecks(actor, "due"),
    full ? workload(actor, now) : Promise.resolve(null),
  ]);
  const late = await prisma.milestone.findMany({
    where: {
      projectId: { in: projects.map((p) => p.id) },
      status: { in: ["planned", "in_progress"] },
      dueDate: { lt: dateOnly(toDateKey(now, TIME_ZONE)) },
    },
    include: { project: { select: { id: true, number: true, name: true } } },
    orderBy: { dueDate: "asc" },
    take: 15,
  });
  const { route } = getRoute("ops.home");
  const byStage = (["planning", "execution", "go_live", "support", "renewal"] as const).map((s) => ({
    stage: s,
    count: projects.filter((p) => p.stage === s).length,
  }));

  return (
    <>
      <PageHeader
        eyebrow="Operations · Ch.04"
        title={route.label}
        description={route.purpose}
        icon="folder-kanban"
        accent="operations"
      />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <KpiTile label="In delivery" value={projects.length} href="/ops/projects" accent="operations" />
          <KpiTile label="Late milestones" value={late.length} accent="operations" alert={late.length > 0} />
          <KpiTile
            label="Open tickets"
            value={tickets.length}
            hint={`${tickets.filter((t) => t.breachedAt).length} past SLA`}
            href="/ops/support"
            accent="operations"
            alert={tickets.some((t) => t.breachedAt)}
          />
          <KpiTile
            label="Health checks due"
            value={checks.filter((c) => c.dueAt <= now).length}
            href="/ops/health-checks"
            accent="operations"
          />
        </div>
        {projects.length === 0 ? (
          <EmptyState icon="folder-kanban" title={route.emptyState.title} nextAction={route.emptyState.nextAction} />
        ) : (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader title="Delivery by stage" />
              <ul className="flex flex-col gap-2 text-sm">
                {byStage.map((s) => (
                  <li key={s.stage} className="flex justify-between">
                    <span>{STAGE_LABELS[s.stage]}</span>
                    <span className="tabular-nums">{s.count}</span>
                  </li>
                ))}
              </ul>
            </Card>
            <Card>
              <CardHeader
                title="Late milestones"
                description="Reminder to the PM, then the Owner after 3 working days (OPS-S8)"
              />
              {late.length === 0 ? (
                <p className="text-sm text-muted-foreground">Nothing late.</p>
              ) : (
                <ul className="flex flex-col gap-2 text-sm">
                  {late.map((m) => (
                    <li key={m.id} className="flex justify-between gap-3">
                      <Link href={`/ops/projects/${m.project.id}`} className="hover:underline">
                        {m.project.number}: {m.name}
                      </Link>
                      <StatusBadge tone="danger">{formatDate(m.dueDate, "UTC")}</StatusBadge>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>
        )}
        {load && (
          <Card>
            <CardHeader title="Workload" description="Open tasks per person per week (OPS-10)" />
            {load.rows.length === 0 ? (
              <p className="text-sm text-muted-foreground">No open tasks in the next four weeks.</p>
            ) : (
              <TableWrap label="Workload">
                <thead>
                  <tr>
                    <th className={th}>Person</th>
                    <th className={th}>Overdue</th>
                    {load.weeks.map((w, i) => (
                      <th key={w.key} className={th}>
                        {i === 0
                          ? "This week"
                          : `Week of ${formatDate(new Date(`${w.label}T12:00:00+05:30`)).slice(0, 6)}`}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {load.rows.map((r) => (
                    <tr key={r.id}>
                      <td className={td}>{r.name}</td>
                      <td className={`${td} tabular-nums`}>
                        {r.overdue > 0 ? <StatusBadge tone="danger">{r.overdue}</StatusBadge> : 0}
                      </td>
                      {r.perWeek.map((n, i) => (
                        <td key={i} className={`${td} tabular-nums`}>
                          {n}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </TableWrap>
            )}
          </Card>
        )}
      </div>
    </>
  );
}
