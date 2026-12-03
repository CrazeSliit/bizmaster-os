import type { Metadata } from "next";
import { getRoute } from "@/config/modules";
import { requirePage } from "@/server/auth/next";
import { listRisks } from "@/server/services/adoption";
import { activeUserOptions } from "@/server/services/users";
import { PageHeader } from "@/components/shared/page-header";
import { Disclosure } from "@/components/shared/disclosure";
import { Card } from "@/components/ui/card";
import { StatusBadge, dueTone } from "@/components/ui/status";
import { formatDate } from "@/lib/dates";
import { RiskForm } from "../forms";

export const metadata: Metadata = { title: getRoute("adoption.risks").route.label };

/** ADP-05: the six rollout risks, each with symptoms, mitigation, owner, status and a review date (a passed date → task). */
export default async function RisksPage() {
  const actor = await requirePage("app", "adoption.risks");
  const full = actor.access.adoption === "full";
  const [risks, users] = await Promise.all([listRisks(actor), full ? activeUserOptions(actor) : Promise.resolve([])]);
  const { route } = getRoute("adoption.risks");
  return (
    <>
      <PageHeader eyebrow="Adoption · Ch.13" title={route.label} description={route.purpose} icon="alert-triangle" />
      <div className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-8 sm:px-6 lg:px-10">
        {risks.map((r) => (
          <Card key={r.id}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="max-w-3xl">
                <p className="font-semibold">{r.title}</p>
                <p className="text-sm text-muted-foreground">Symptoms: {r.symptoms}</p>
                <p className="mt-1 text-sm">Mitigation: {r.mitigation}</p>
              </div>
              <div className="flex flex-col items-end gap-1 text-sm">
                <StatusBadge tone={r.status === "closed" ? "success" : r.status === "monitoring" ? "info" : "warning"}>
                  {r.status}
                </StatusBadge>
                <span className="text-xs text-muted-foreground">{r.owner ?? "No owner"}</span>
                {r.reviewDate && (
                  <StatusBadge tone={dueTone(r.reviewDate)}>Review {formatDate(r.reviewDate, "UTC")}</StatusBadge>
                )}
              </div>
            </div>
            {full && (
              <Disclosure title="Update" icon="chevron" className="mt-3">
                <RiskForm
                  risk={{
                    id: r.id,
                    status: r.status,
                    ownerId: r.ownerId ?? "",
                    mitigation: r.mitigation,
                    reviewDate: r.reviewDate?.toISOString().slice(0, 10) ?? "",
                  }}
                  users={users}
                />
              </Disclosure>
            )}
          </Card>
        ))}
      </div>
    </>
  );
}
