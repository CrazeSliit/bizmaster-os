import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePage } from "@/server/auth/next";
import { NotFoundError } from "@/server/errors";
import { DELIVERY_STAGES, STAGE_LABELS, getProject, projectFormOptions } from "@/server/services/ops/projects";
import { PageHeader } from "@/components/shared/page-header";
import { Disclosure } from "@/components/shared/disclosure";
import { Card, CardHeader } from "@/components/ui/card";
import { Callout, StatusBadge, dueTone } from "@/components/ui/status";
import { TIME_ZONE } from "@/config/brand";
import { formatDate, formatDateTime } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { toDateKey } from "@/lib/workdays";
import {
  AcceptanceForm,
  CancelDealForm,
  ExecutionChecksForm,
  HandoverForm,
  IssuesForm,
  LessonForm,
  MemberForm,
  MilestoneForm,
  MilestoneStep,
  RenewalDecisionForm,
  ScopeForm,
  StageMoveForm,
} from "../../forms";

export const metadata: Metadata = { title: "Project" };

export default async function ProjectPage({ params }: { params: Promise<{ id: string }> }) {
  const actor = await requirePage("app", "ops.project");
  const { id } = await params;
  let data;
  try {
    data = await getProject(actor, id);
  } catch (e) {
    if (e instanceof NotFoundError) notFound();
    throw e;
  }
  const { project: p, missing, tasks, invoices, canEdit, handoverMissing } = data;
  const options = canEdit ? await projectFormOptions(actor) : null;
  const today = toDateKey(new Date(), TIME_ZONE);
  const idx = DELIVERY_STAGES.indexOf(p.stage);
  const next = idx >= 0 && idx < DELIVERY_STAGES.length - 1 ? DELIVERY_STAGES[idx + 1] : undefined;
  const previous = idx > 0 && p.stage !== "closed" ? DELIVERY_STAGES[idx - 1] : undefined;
  const open = p.stage !== "closed" && p.stage !== "cancelled";
  const creds = Array.isArray(p.handover?.credentialReferences)
    ? (p.handover!.credentialReferences as { system: string; vaultReference: string }[])
    : [];

  return (
    <>
      <PageHeader
        eyebrow={`Operations · ${p.number}`}
        title={p.name}
        description={`${p.client.company.name} · ${p.template?.name ?? "No template"}`}
        icon="folder-kanban"
        accent="operations"
      />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        <div className="flex flex-wrap gap-4 text-sm">
          <Link href="/ops/projects" className="text-muted-foreground hover:text-foreground">
            ← Projects
          </Link>
          <Link href={`/ops/clients/${p.clientId}`} className="text-muted-foreground hover:text-foreground">
            Client
          </Link>
          <Link href={`/lifecycle/${p.clientId}`} className="text-muted-foreground hover:text-foreground">
            Lifecycle
          </Link>
        </div>
        {p.stage === "cancelled" && (
          <Callout tone="neutral" title="Cancelled">
            {p.cancelReason}
          </Callout>
        )}
        {!canEdit && open && (
          <Callout tone="info">You can follow this project; its PM ({p.pm.name}) or Operations runs it.</Callout>
        )}

        <Card>
          <CardHeader
            title="Stage"
            description="Each stage has a definition of done the server checks before the project moves on (OPS-03)"
          />
          <ol className="flex flex-wrap gap-2 text-sm">
            {DELIVERY_STAGES.map((s, i) => (
              <li key={s}>
                <StatusBadge tone={s === p.stage ? "info" : i < idx || p.stage === "closed" ? "success" : "neutral"}>
                  {i < idx || p.stage === "closed" ? "✓ " : ""}
                  {STAGE_LABELS[s]}
                </StatusBadge>
              </li>
            ))}
          </ol>
          {open && (
            <div className="mt-4 grid grid-cols-1 gap-6 lg:grid-cols-2">
              <div className="text-sm">
                <p className="font-medium">To leave {STAGE_LABELS[p.stage]}:</p>
                {missing.length === 0 ? (
                  <p className="text-muted-foreground">Done — ready to move on.</p>
                ) : (
                  <ul className="mt-1 list-disc pl-5 text-muted-foreground">
                    {missing.map((m) => (
                      <li key={m}>{m}</li>
                    ))}
                  </ul>
                )}
                {p.nextAction && (
                  <p className="mt-3">
                    Next: {p.nextAction}
                    {p.nextActionDueAt && (
                      <span className="ml-2">
                        <StatusBadge tone={dueTone(p.nextActionDueAt)}>{formatDate(p.nextActionDueAt)}</StatusBadge>
                      </span>
                    )}
                  </p>
                )}
              </div>
              {canEdit && (
                <div className="flex flex-col gap-4">
                  {p.stage === "planning" &&
                    (p.scopeSignedOffAt ? (
                      <p className="text-sm">
                        Scope signed {formatDate(p.scopeSignedOffAt)} by {p.scopeSignedOffBy}.
                      </p>
                    ) : (
                      <ScopeForm id={p.id} today={today} />
                    ))}
                  {p.stage === "execution" && (
                    <ExecutionChecksForm id={p.id} qa={!!p.internalQaPassedAt} feedback={!!p.feedbackLoggedAt} />
                  )}
                  {p.stage === "go_live" &&
                    (p.clientAcceptedAt ? (
                      <p className="text-sm">
                        Accepted {formatDate(p.clientAcceptedAt)} by {p.clientAcceptedBy}.
                      </p>
                    ) : (
                      <AcceptanceForm id={p.id} today={today} />
                    ))}
                  {p.stage === "support" && !p.issuesResolvedAt && <IssuesForm id={p.id} />}
                  {p.stage === "renewal" && !p.renewalDecision && <RenewalDecisionForm id={p.id} />}
                  <StageMoveForm
                    id={p.id}
                    version={p.version}
                    next={next ? { stage: next, label: STAGE_LABELS[next] } : undefined}
                    previous={previous ? { stage: previous, label: STAGE_LABELS[previous] } : undefined}
                  />
                </div>
              )}
            </div>
          )}
        </Card>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <Card className="lg:col-span-2">
            <CardHeader
              title="Milestones"
              description="Late → reminder to the PM; 3 working days late → the Owner (OPS-S8)"
            />
            {p.milestones.length === 0 ? (
              <p className="text-sm text-muted-foreground">No milestones — add the first one below.</p>
            ) : (
              <ul className="flex flex-col gap-3">
                {p.milestones.map((m) => {
                  const openM = m.status === "planned" || m.status === "in_progress";
                  return (
                    <li key={m.id} className="rounded-xl border border-border p-3 text-sm">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <span>
                          <span className="font-medium">{m.name}</span>
                          <span className="block text-xs text-muted-foreground">
                            {STAGE_LABELS[m.stage]} · {m.owner.name}
                            {m.billable && m.amount
                              ? ` · billable ${formatMoney(m.amount, m.currency)}`
                              : m.billable
                                ? " · billable"
                                : ""}
                          </span>
                        </span>
                        <StatusBadge tone={openM ? dueTone(m.dueDate) : "success"}>
                          {openM
                            ? formatDate(m.dueDate, "UTC")
                            : m.status === "approved"
                              ? "Accepted by the client"
                              : "Done"}
                        </StatusBadge>
                      </div>
                      {openM && canEdit && (
                        <div className="mt-2 grid grid-cols-1 gap-2 lg:grid-cols-2">
                          <MilestoneStep projectId={p.id} id={m.id} step="complete" label="Mark done" />
                          <Disclosure title="Reschedule" icon="chevron">
                            <MilestoneStep
                              projectId={p.id}
                              id={m.id}
                              step="reschedule"
                              label="Move the date"
                              withDate
                            />
                          </Disclosure>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            {canEdit && options && open && (
              <Disclosure title="Add a milestone" icon="plus" className="mt-4">
                <MilestoneForm projectId={p.id} users={options.users} me={p.pmId} />
              </Disclosure>
            )}
          </Card>
          <Card>
            <CardHeader title="Team" />
            <ul className="flex flex-col gap-1 text-sm">
              {p.members.map((m) => (
                <li key={m.id}>
                  {m.user.name} <span className="text-xs text-muted-foreground">{m.role}</span>
                </li>
              ))}
            </ul>
            {canEdit && options && open && (
              <Disclosure title="Add someone" icon="plus" className="mt-3">
                <MemberForm id={p.id} users={options.users} />
              </Disclosure>
            )}
            {invoices.length > 0 && (
              <>
                <h3 className="mt-5 mb-2 text-sm font-semibold">Invoices</h3>
                <ul className="flex flex-col gap-1 text-sm">
                  {invoices.map((i) => (
                    <li key={i.id}>
                      <Link href={`/finance/invoices/${i.id}`} className="hover:underline">
                        {i.number ?? "Draft"} · {i.scheduleLabel}
                      </Link>{" "}
                      <span className="text-xs text-muted-foreground">
                        {formatMoney(i.total, i.currency)} · {i.status.replace("_", " ")}
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </Card>
        </div>

        <Card>
          <CardHeader
            title="Handover pack"
            description="Stored with the client; go-live can't complete without every item (OPS-05)"
          />
          {handoverMissing.length === 0 ? (
            <Callout tone="success">Complete.</Callout>
          ) : (
            <p className="mb-3 text-sm text-muted-foreground">Missing: {handoverMissing.join(", ")}.</p>
          )}
          {canEdit ? (
            <HandoverForm
              id={p.id}
              values={{
                documentationUrl: p.handover?.documentationUrl ?? "",
                trainingNotesUrl: p.handover?.trainingNotesUrl ?? "",
                supportContacts: p.handover?.supportContacts ?? "",
                renewalDate: p.handover?.renewalDate?.toISOString().slice(0, 10) ?? "",
                credentials: creds,
              }}
            />
          ) : (
            creds.length > 0 && (
              <ul className="text-sm">
                {creds.map((c) => (
                  <li key={c.system}>
                    {c.system}: {c.vaultReference}
                  </li>
                ))}
              </ul>
            )
          )}
        </Card>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader title="Lessons learned" description="At least one before the project can close (OPS-07)" />
            {p.lessons.length === 0 ? (
              <p className="text-sm text-muted-foreground">None yet.</p>
            ) : (
              <ul className="flex flex-col gap-2 text-sm">
                {p.lessons.map((l) => (
                  <li key={l.id} className="border-l-2 border-border pl-3">
                    {l.text}
                    <span className="block text-xs text-muted-foreground">
                      {formatDate(l.createdAt)}
                      {l.sopId ? " · linked to an SOP" : ""}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {options && <LessonForm id={p.id} sops={options.sops.map((s) => ({ id: s.id, name: s.title }))} />}
          </Card>
          <Card>
            <CardHeader title="Open tasks" />
            {tasks.length === 0 ? (
              <p className="text-sm text-muted-foreground">No open tasks.</p>
            ) : (
              <ul className="flex flex-col gap-2 text-sm">
                {tasks.map((t) => (
                  <li key={t.id} className="flex justify-between gap-3">
                    <Link href={`/tasks?focus=${t.id}`} className="hover:underline">
                      {t.title}
                      <span className="block text-xs text-muted-foreground">{t.owner?.name}</span>
                    </Link>
                    {t.dueAt && <StatusBadge tone={dueTone(t.dueAt)}>{formatDate(t.dueAt)}</StatusBadge>}
                  </li>
                ))}
              </ul>
            )}
            {p.tickets.length > 0 && (
              <>
                <h3 className="mt-5 mb-2 text-sm font-semibold">Support tickets</h3>
                <ul className="flex flex-col gap-1 text-sm">
                  {p.tickets.map((t) => (
                    <li key={t.id}>
                      <Link href={`/ops/support?focus=${t.id}`} className="hover:underline">
                        {t.number}: {t.title}
                      </Link>{" "}
                      <span className="text-xs text-muted-foreground">{t.status.replace("_", " ")}</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </Card>
        </div>
        {p.deal &&
          open &&
          actor.access.crm === "full" &&
          (p.stage === "planning" || p.stage === "execution" || p.stage === "go_live") && (
            <Disclosure title={`Cancel deal ${p.deal.number}`} icon="chevron">
              <CancelDealForm dealId={p.deal.id} />
            </Disclosure>
          )}
        <p className="text-xs text-muted-foreground">
          Started {formatDate(p.startDate, "UTC")}
          {p.targetDate ? ` · target ${formatDate(p.targetDate, "UTC")}` : ""}
          {p.goLiveAt ? ` · live ${formatDateTime(p.goLiveAt)}` : ""}
          {p.closedAt ? ` · closed ${formatDateTime(p.closedAt)}` : ""}
        </p>
      </div>
    </>
  );
}
