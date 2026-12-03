import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePage } from "@/server/auth/next";
import { NotFoundError } from "@/server/errors";
import { getClient } from "@/server/services/ops/clients";
import { STAGE_LABELS } from "@/server/services/ops/projects";
import { PageHeader } from "@/components/shared/page-header";
import { Disclosure } from "@/components/shared/disclosure";
import { Card, CardHeader } from "@/components/ui/card";
import { Callout, StatusBadge, dueTone } from "@/components/ui/status";
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { EmailDraftForm, HealthCheckForm, OnboardingToggle, UpsellButton } from "../../forms";

export const metadata: Metadata = { title: "Client" };

export default async function ClientPage({ params }: { params: Promise<{ id: string }> }) {
  const actor = await requirePage("app", "ops.client");
  const { id } = await params;
  let data;
  try {
    data = await getClient(actor, id);
  } catch (e) {
    if (e instanceof NotFoundError) notFound();
    throw e;
  }
  const { client: c, drafts, renewals, folders, canEdit } = data;
  const onboardingDone = c.onboardingItems.filter((i) => i.done).length;
  const dueCheck = c.healthChecks.find((h) => !h.completedAt);
  const canDraft = (ownerId: string) => ownerId === actor.userId || actor.isOwner;

  return (
    <>
      <PageHeader
        eyebrow="Operations · Client"
        title={c.company.name}
        description={`Account manager ${c.accountManager.name}${c.healthScore ? ` · health ${c.healthScore.toString()}/5` : ""}`}
        icon="users"
        accent="operations"
      />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        <div className="flex flex-wrap gap-4 text-sm">
          <Link href="/ops/clients" className="text-muted-foreground hover:text-foreground">
            ← Clients
          </Link>
          <Link href={`/lifecycle/${c.id}`} className="text-muted-foreground hover:text-foreground">
            Lifecycle (13 stages)
          </Link>
          {actor.access.crm !== "none" && (
            <Link href={`/crm/companies/${c.companyId}`} className="text-muted-foreground hover:text-foreground">
              CRM record
            </Link>
          )}
        </div>
        {c.status === "at_risk" && (
          <Callout tone="danger" title="At risk">
            The last health check scored {c.healthScore?.toString()}/5 — agree a recovery plan with the client.
          </Callout>
        )}

        {drafts.length > 0 && (
          <Card>
            <CardHeader
              title="Email drafts to review"
              description="Nothing goes to the client until a person sends it"
            />
            <div className="flex flex-col gap-6">
              {drafts.map((d) =>
                canDraft(d.ownerId) ? (
                  <EmailDraftForm
                    key={d.id}
                    draft={{ id: d.id, toEmail: d.toEmail, subject: d.subject, body: d.body }}
                  />
                ) : (
                  <p key={d.id} className="text-sm">
                    {d.subject} — waiting for its owner.
                  </p>
                ),
              )}
            </div>
          </Card>
        )}

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader
              title={`Onboarding (${onboardingDone}/${c.onboardingItems.length})`}
              description="Welcome, requirements, access (references only), kickoff (OPS-02)"
            />
            <ul className="flex flex-col gap-3">
              {c.onboardingItems.map((i) => (
                <li key={i.id} className="flex flex-col gap-2 border-l-2 border-border pl-3 text-sm">
                  <span className="flex items-center gap-2">
                    <StatusBadge tone={i.done ? "success" : "neutral"}>{i.done ? "Done" : "To do"}</StatusBadge>
                    {i.label}
                  </span>
                  {i.notes && <span className="text-xs text-muted-foreground">{i.notes}</span>}
                  {canEdit && (
                    <OnboardingToggle
                      clientId={c.id}
                      id={i.id}
                      done={i.done}
                      label={i.label}
                      notes={i.notes ?? ""}
                      isAccess={i.key === "access"}
                    />
                  )}
                </li>
              ))}
            </ul>
          </Card>
          <Card>
            <CardHeader title="Delivery" />
            {c.projects.length === 0 ? (
              <p className="text-sm text-muted-foreground">No projects.</p>
            ) : (
              <ul className="flex flex-col gap-2 text-sm">
                {c.projects.map((p) => (
                  <li key={p.id} className="flex justify-between gap-3">
                    <Link href={`/ops/projects/${p.id}`} className="hover:underline">
                      {p.name}
                      <span className="block text-xs text-muted-foreground">
                        {p.number} · {p.pm.name}
                      </span>
                    </Link>
                    <StatusBadge tone={p.stage === "closed" ? "success" : p.stage === "cancelled" ? "neutral" : "info"}>
                      {STAGE_LABELS[p.stage]}
                    </StatusBadge>
                  </li>
                ))}
              </ul>
            )}
            <h3 className="mt-5 mb-2 text-sm font-semibold">Client folder (Drive)</h3>
            {folders.length === 0 ? (
              <p className="text-sm text-muted-foreground">No folder yet.</p>
            ) : (
              <ul className="flex flex-col gap-1 text-xs text-muted-foreground">
                {folders.map((f) => (
                  <li key={f.id}>
                    {f.title} —{" "}
                    {f.syncStatus === "queued" ? "queued for Drive (connect Google Drive in Documents)" : f.syncStatus}
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        <Card>
          <CardHeader
            title="Health checks"
            description="30 days after go-live, then quarterly; ≤ 2 flags the client at risk (OPS-06)"
          />
          {dueCheck && canEdit && (
            <div className="mb-6">
              <p className="mb-3 text-sm font-medium">
                Due {formatDate(dueCheck.dueAt, "UTC")} (
                {dueCheck.type === "golive_plus_30" ? "30 days after go-live" : "quarterly"}){" "}
                <StatusBadge tone={dueTone(dueCheck.dueAt)}>{dueCheck.owner.name}</StatusBadge>
              </p>
              <HealthCheckForm id={dueCheck.id} />
            </div>
          )}
          <ul className="flex flex-col gap-3 text-sm">
            {c.healthChecks
              .filter((h) => h.completedAt)
              .map((h) => (
                <li key={h.id} className="border-l-2 border-border pl-3">
                  <span className="font-medium tabular-nums">{h.score?.toString()}/5</span> ·{" "}
                  {formatDate(h.completedAt!)} · value {h.valueScore}, satisfaction {h.satisfactionScore}, usage{" "}
                  {h.usageScore}, payment {h.paymentScore}
                  {h.notes && <span className="block text-muted-foreground">{h.notes}</span>}
                  {h.upsellNotes && (
                    <span className="mt-1 flex flex-wrap items-center gap-2">
                      Upsell idea: {h.upsellNotes}
                      {h.upsellOpportunityId ? (
                        <Link href={`/crm/opportunities/${h.upsellOpportunityId}`} className="underline">
                          Opportunity
                        </Link>
                      ) : (
                        canEdit && <UpsellButton id={h.id} />
                      )}
                    </span>
                  )}
                </li>
              ))}
          </ul>
        </Card>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader title="Support" />
            {c.tickets.length === 0 ? (
              <p className="text-sm text-muted-foreground">No tickets.</p>
            ) : (
              <ul className="flex flex-col gap-2 text-sm">
                {c.tickets.map((t) => (
                  <li key={t.id} className="flex justify-between gap-3">
                    <Link href={`/ops/support?focus=${t.id}`} className="hover:underline">
                      {t.number}: {t.title}
                      <span className="block text-xs text-muted-foreground">{t.assignee.name}</span>
                    </Link>
                    <StatusBadge tone={t.breachedAt && !t.resolvedAt ? "danger" : t.resolvedAt ? "success" : "info"}>
                      {t.status.replace("_", " ")}
                    </StatusBadge>
                  </li>
                ))}
              </ul>
            )}
            <Link
              href={`/ops/support?client=${c.id}`}
              className="mt-3 inline-block text-sm underline underline-offset-4"
            >
              Log a ticket
            </Link>
          </Card>
          <Card>
            <CardHeader title="Renewals" description="Services BIZmaster renews for this client" />
            {renewals.length === 0 ? (
              <p className="text-sm text-muted-foreground">None.</p>
            ) : (
              <ul className="flex flex-col gap-2 text-sm">
                {renewals.map((r) => (
                  <li key={r.id} className="flex justify-between gap-3">
                    <Link href={`/renewals/${r.id}`} className="hover:underline">
                      {r.name}
                      <span className="block text-xs text-muted-foreground">
                        {r.provider} · {formatMoney(r.cost, r.currency)}
                      </span>
                    </Link>
                    <StatusBadge tone={r.status === "draft" ? "warning" : dueTone(r.renewalDate)}>
                      {r.status === "draft" ? "Draft — confirm" : formatDate(r.renewalDate, "UTC")}
                    </StatusBadge>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
        <Disclosure title="Contacts" icon="chevron">
          <ul className="flex flex-col gap-1 text-sm">
            {c.company.contacts.map((ct) => (
              <li key={ct.id}>
                {ct.name}
                {ct.isDecisionMaker ? " (decision-maker)" : ""} · {[ct.email, ct.phone].filter(Boolean).join(" · ")}
              </li>
            ))}
          </ul>
        </Disclosure>
      </div>
    </>
  );
}
