import type { Metadata } from "next";
import Link from "next/link";
import { getRoute } from "@/config/modules";
import { requirePage } from "@/server/auth/next";
import { listHealthChecks } from "@/server/services/ops/clients";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState } from "@/components/shared/empty-state";
import { Disclosure } from "@/components/shared/disclosure";
import { LinkTabs } from "@/components/shared/link-tabs";
import { Card } from "@/components/ui/card";
import { StatusBadge, dueTone } from "@/components/ui/status";
import { formatDate } from "@/lib/dates";
import { HealthCheckForm, UpsellButton } from "../forms";

export const metadata: Metadata = { title: getRoute("ops.health").route.label };

export default async function HealthChecksPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string; focus?: string }>;
}) {
  const actor = await requirePage("app", "ops.health");
  const sp = await searchParams;
  const view = sp.view === "done" ? "done" : "due";
  const rows = await listHealthChecks(actor, view);
  const { route } = getRoute("ops.health");
  const canEdit = (ownerId: string) => actor.access.projects === "full" || ownerId === actor.userId;
  return (
    <>
      <PageHeader
        eyebrow="Operations · Ch.04"
        title={route.label}
        description={route.purpose}
        icon="heart-pulse"
        accent="operations"
      />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        <LinkTabs
          label="Health check views"
          current={view}
          items={[
            { key: "due", label: "Scheduled", href: "/ops/health-checks" },
            { key: "done", label: "Completed", href: "/ops/health-checks?view=done" },
          ]}
        />
        {rows.length === 0 ? (
          <EmptyState
            icon="heart-pulse"
            title={view === "due" ? route.emptyState.title : "No completed health checks yet."}
            nextAction={route.emptyState.nextAction}
          />
        ) : (
          <div className="flex flex-col gap-3">
            {rows.map((h) => (
              <Card key={h.id} id={h.id} className={sp.focus === h.id ? "ring-2 ring-ring" : undefined}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <Link href={`/ops/clients/${h.clientId}`} className="font-semibold hover:underline">
                      {h.client.company.name}
                    </Link>
                    <p className="text-xs text-muted-foreground">
                      {h.type === "golive_plus_30" ? "30 days after go-live" : "Quarterly"} · {h.owner.name}
                    </p>
                  </div>
                  {h.completedAt ? (
                    <StatusBadge tone={h.churnRisk ? "danger" : "success"}>
                      {h.score?.toString()}/5 · {formatDate(h.completedAt)}
                    </StatusBadge>
                  ) : (
                    <StatusBadge tone={dueTone(h.dueAt)}>Due {formatDate(h.dueAt, "UTC")}</StatusBadge>
                  )}
                </div>
                {h.completedAt ? (
                  <div className="mt-2 text-sm">
                    value {h.valueScore} · satisfaction {h.satisfactionScore} · usage {h.usageScore} · payment{" "}
                    {h.paymentScore}
                    {h.notes && <p className="text-muted-foreground">{h.notes}</p>}
                    {h.upsellNotes && (
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        Upsell: {h.upsellNotes}
                        {h.upsellOpportunityId ? (
                          <Link href={`/crm/opportunities/${h.upsellOpportunityId}`} className="underline">
                            Opportunity
                          </Link>
                        ) : (
                          canEdit(h.ownerId) && <UpsellButton id={h.id} />
                        )}
                      </div>
                    )}
                  </div>
                ) : (
                  canEdit(h.ownerId) && (
                    <Disclosure
                      title="Do the health check"
                      icon="chevron"
                      className="mt-3"
                      defaultOpen={sp.focus === h.id}
                    >
                      <HealthCheckForm id={h.id} />
                    </Disclosure>
                  )
                )}
              </Card>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
