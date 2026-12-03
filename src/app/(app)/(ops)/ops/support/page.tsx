import type { Metadata } from "next";
import Link from "next/link";
import { getRoute } from "@/config/modules";
import { requirePage } from "@/server/auth/next";
import { prisma } from "@/server/db";
import { listTickets } from "@/server/services/ops/support";
import { projectScope } from "@/server/services/ops/projects";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState } from "@/components/shared/empty-state";
import { Disclosure } from "@/components/shared/disclosure";
import { LinkTabs } from "@/components/shared/link-tabs";
import { Card } from "@/components/ui/card";
import { Field, Input } from "@/components/ui/form";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status";
import { formatDateTime, relativeDue, toLocalInput } from "@/lib/dates";
import { TicketForm, TicketUpdateForm } from "../forms";

export const metadata: Metadata = { title: getRoute("ops.support").route.label };

const VIEWS = [
  { key: "open", label: "Open" },
  { key: "breached", label: "Past SLA" },
  { key: "mine", label: "Assigned to me" },
  { key: "closed", label: "Resolved / closed" },
] as const;

export default async function SupportPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string; q?: string; focus?: string; client?: string }>;
}) {
  const actor = await requirePage("app", "ops.support");
  const sp = await searchParams;
  const view = VIEWS.find((v) => v.key === sp.view)?.key ?? "open";
  const now = new Date();
  const [rows, clients, projects, users] = await Promise.all([
    listTickets(actor, { view, q: sp.q }),
    prisma.client.findMany({
      where: actor.access.projects === "full" ? {} : { accountManagerId: actor.userId },
      include: { company: { select: { name: true } } },
      orderBy: { company: { name: "asc" } },
    }),
    prisma.project.findMany({
      where: { ...projectScope(actor), stage: { notIn: ["closed", "cancelled"] } },
      select: { id: true, name: true, clientId: true },
    }),
    prisma.user.findMany({ where: { status: "active" }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
  ]);
  const { route } = getRoute("ops.support");
  return (
    <>
      <PageHeader
        eyebrow="Operations · Ch.04"
        title={route.label}
        description={route.purpose}
        icon="life-buoy"
        accent="operations"
      />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        {clients.length > 0 && (
          <Disclosure title="Log a ticket" icon="plus" defaultOpen={!!sp.client}>
            <TicketForm
              clients={clients.map((c) => ({ id: c.id, name: c.company.name }))}
              projects={projects}
              users={users}
            />
          </Disclosure>
        )}
        <LinkTabs
          label="Ticket views"
          current={view}
          items={VIEWS.map((v) => ({ key: v.key, label: v.label, href: `/ops/support?view=${v.key}` }))}
        />
        <form method="get" className="flex flex-wrap items-end gap-3" aria-label="Search tickets">
          <input type="hidden" name="view" value={view} />
          <Field label="Search" htmlFor="q" className="min-w-56 flex-1">
            <Input id="q" name="q" defaultValue={sp.q} placeholder="TKT number, issue or client" />
          </Field>
          <Button type="submit" variant="outline">
            Search
          </Button>
        </form>
        {rows.length === 0 ? (
          <EmptyState icon="life-buoy" title={route.emptyState.title} nextAction={route.emptyState.nextAction} />
        ) : (
          <div className="flex flex-col gap-3">
            {rows.map((t) => {
              const open = ["open", "in_progress", "waiting_client"].includes(t.status);
              const canUpdate = actor.access.projects === "full" || t.assignee.id === actor.userId;
              return (
                <Card key={t.id} id={t.id} className={sp.focus === t.id ? "ring-2 ring-ring" : undefined}>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <p className="font-semibold">
                        {t.number} · {t.title}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {t.client.company.name}
                        {t.project ? (
                          <>
                            {" · "}
                            <Link href={`/ops/projects/${t.project.id}`} className="hover:underline">
                              {t.project.number}
                            </Link>
                          </>
                        ) : null}{" "}
                        · {t.assignee.name} · opened {formatDateTime(t.createdAt)}
                      </p>
                      <p className="mt-1 text-sm whitespace-pre-line">{t.description}</p>
                    </div>
                    <div className="flex flex-col items-end gap-1">
                      <StatusBadge
                        tone={t.priority === "urgent" ? "danger" : t.priority === "high" ? "warning" : "neutral"}
                      >
                        {t.priority}
                      </StatusBadge>
                      {open ? (
                        <StatusBadge tone={t.slaDueAt < now ? "danger" : "info"}>
                          SLA {t.slaDueAt < now ? "breached" : relativeDue(t.slaDueAt, now)}
                        </StatusBadge>
                      ) : (
                        <StatusBadge tone="success">{t.status}</StatusBadge>
                      )}
                    </div>
                  </div>
                  {t.nextAction && (
                    <p className="mt-2 text-sm">
                      Next: {t.nextAction}
                      {t.nextActionDueAt ? ` · ${formatDateTime(t.nextActionDueAt)}` : ""}
                    </p>
                  )}
                  {open && canUpdate && (
                    <Disclosure title="Update" icon="chevron" className="mt-3" defaultOpen={sp.focus === t.id}>
                      <TicketUpdateForm
                        ticket={{
                          id: t.id,
                          version: t.version,
                          status: t.status,
                          assigneeId: t.assignee.id,
                          nextAction: t.nextAction ?? "",
                          nextActionDueAt: toLocalInput(t.nextActionDueAt),
                        }}
                        users={users}
                      />
                    </Disclosure>
                  )}
                </Card>
              );
            })}
          </div>
        )}
      </div>
    </>
  );
}
