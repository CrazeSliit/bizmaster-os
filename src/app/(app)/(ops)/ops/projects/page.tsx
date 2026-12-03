import type { Metadata } from "next";
import Link from "next/link";
import { getRoute } from "@/config/modules";
import { requirePage } from "@/server/auth/next";
import { listProjects, projectFormOptions, STAGE_LABELS } from "@/server/services/ops/projects";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState } from "@/components/shared/empty-state";
import { Disclosure } from "@/components/shared/disclosure";
import { LinkTabs } from "@/components/shared/link-tabs";
import { Card, TableWrap, td, th } from "@/components/ui/card";
import { Field, Input } from "@/components/ui/form";
import { Button } from "@/components/ui/button";
import { StatusBadge, dueTone } from "@/components/ui/status";
import { TIME_ZONE } from "@/config/brand";
import { formatDate } from "@/lib/dates";
import { toDateKey } from "@/lib/workdays";
import { NewProjectForm } from "../forms";

export const metadata: Metadata = { title: getRoute("ops.projects").route.label };

export default async function ProjectsPage({ searchParams }: { searchParams: Promise<{ view?: string; q?: string }> }) {
  const actor = await requirePage("app", "ops.projects");
  const sp = await searchParams;
  const view = sp.view === "closed" ? "closed" : sp.view === "all" ? "all" : "active";
  const full = actor.access.projects === "full";
  const [rows, options] = await Promise.all([
    listProjects(actor, { view, q: sp.q }),
    full ? projectFormOptions(actor) : Promise.resolve(null),
  ]);
  const { route } = getRoute("ops.projects");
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
        {options && (
          <Disclosure title="New project" icon="plus">
            <p className="mb-4 text-sm text-muted-foreground">
              Won deals start their project by themselves. Use this for extra work for an existing client.
            </p>
            <NewProjectForm
              clients={options.clients}
              templates={options.templates.map((t) => ({ id: t.id, name: t.name }))}
              users={options.users}
              me={actor.userId}
              today={toDateKey(new Date(), TIME_ZONE)}
            />
          </Disclosure>
        )}
        <LinkTabs
          label="Project views"
          current={view}
          items={[
            { key: "active", label: "In delivery", href: "/ops/projects" },
            { key: "closed", label: "Closed / cancelled", href: "/ops/projects?view=closed" },
            { key: "all", label: "All", href: "/ops/projects?view=all" },
          ]}
        />
        <form method="get" className="flex flex-wrap items-end gap-3" aria-label="Search projects">
          <input type="hidden" name="view" value={view} />
          <Field label="Search" htmlFor="q" className="min-w-56 flex-1">
            <Input id="q" name="q" defaultValue={sp.q} placeholder="Project, PRJ number or client" />
          </Field>
          <Button type="submit" variant="outline">
            Search
          </Button>
        </form>
        {rows.length === 0 ? (
          <EmptyState icon="folder-kanban" title={route.emptyState.title} nextAction={route.emptyState.nextAction} />
        ) : (
          <Card>
            <TableWrap label="Projects">
              <thead>
                <tr>
                  <th className={th}>Project</th>
                  <th className={th}>Stage</th>
                  <th className={th}>Next milestone</th>
                  <th className={th}>PM</th>
                  <th className={th}>Next action</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((p) => (
                  <tr key={p.id}>
                    <td className={td}>
                      <Link href={`/ops/projects/${p.id}`} className="font-medium hover:underline">
                        {p.name}
                      </Link>
                      <span className="block text-xs text-muted-foreground">
                        {p.number} · {p.client.company.name}
                      </span>
                    </td>
                    <td className={td}>{STAGE_LABELS[p.stage]}</td>
                    <td className={td}>
                      {p.milestones[0] ? (
                        <>
                          {p.milestones[0].name}
                          <span className="mt-1 block">
                            <StatusBadge tone={dueTone(p.milestones[0].dueDate)}>
                              {formatDate(p.milestones[0].dueDate, "UTC")}
                            </StatusBadge>
                          </span>
                        </>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className={td}>{p.pm.name}</td>
                    <td className={td}>{p.nextAction ?? "—"}</td>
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
