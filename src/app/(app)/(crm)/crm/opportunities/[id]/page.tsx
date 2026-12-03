import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePage } from "@/server/auth/next";
import { NotFoundError } from "@/server/errors";
import { prisma } from "@/server/db";
import { PAYMENT_TERMS, getOpportunity } from "@/server/services/crm/pipeline";
import { crmOwnerOptions } from "@/server/services/users";
import { paymentBadgeForDeal } from "@/server/services/finance/payment-badge";
import { dealInvoices } from "@/server/services/finance/invoices";
import { PageHeader } from "@/components/shared/page-header";
import { Disclosure } from "@/components/shared/disclosure";
import { Card, CardHeader } from "@/components/ui/card";
import { Callout, StatusBadge, dueTone } from "@/components/ui/status";
import { Badge } from "@/components/ui/badge";
import { GeneratePdfButton } from "@/components/shared/pdf-button";
import { SendToClientForm } from "@/components/shared/send-to-client";
import { sendInvoiceToClientAction } from "../../actions";
import {
  BOARD_STAGES,
  STAGE_LABELS,
  OPEN_STAGES,
  boardStage,
  checkStageMove,
  proposalForWon,
  proposalLabel,
  proposalSeqs,
  stageLabel,
} from "@/lib/crm";
import { formatDate, formatDateTime, toLocalInput } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { getSetting } from "@/server/services/settings";
import { TIME_ZONE } from "@/config/brand";
import { addDaysToKey, toDateKey } from "@/lib/workdays";
import { PROPOSAL_STATUS } from "../../proposal-status";
import {
  ActivityForm,
  CreateDealInvoicesForm,
  InvoiceIssueDateForm,
  IssueInvoiceForm,
  LostForm,
  MissingChecklist,
  PaymentSlipForm,
  OpportunityFieldsForm,
  ProposalBuilder,
  ProposalStep,
  QualificationForm,
  ReopenForm,
  WonForm,
} from "../../forms";

const INVOICE_KIND_LABELS: Record<string, string> = {
  advance: "Advance",
  interim: "Interim",
  final: "Final",
  recurring: "Recurring",
};
const INVOICE_STATUS_LABELS: Record<string, string> = {
  draft: "Draft",
  ready: "Ready to issue",
  approved: "Issued",
  sent: "Sent, waiting for payment",
  partly_paid: "Part paid",
  paid: "Paid",
  overdue: "Overdue",
  void: "Void",
  written_off: "Written off",
};

export const metadata: Metadata = { title: "Project" };

export default async function OpportunityPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ created?: string }>;
}) {
  const actor = await requirePage("app", "crm.opportunity");
  const { id } = await params;
  const { created } = await searchParams;
  let data;
  try {
    data = await getOpportunity(actor, id);
  } catch (e) {
    if (e instanceof NotFoundError) notFound();
    throw e;
  }
  const { opp, facts, lead, lostReason, canEdit } = data;
  const open = OPEN_STAGES.includes(opp.stage);
  const [users, units, reasons, catalog, taxRates, rules, badge, billing] = await Promise.all([
    canEdit ? crmOwnerOptions(actor) : Promise.resolve([]),
    prisma.businessUnit.findMany({
      where: { active: true },
      select: { id: true, name: true },
      orderBy: { sortOrder: "asc" },
    }),
    prisma.lostReason.findMany({
      where: { active: true },
      orderBy: { sortOrder: "asc" },
      select: { id: true, label: true },
    }),
    prisma.serviceCatalogItem.findMany({ where: { active: true }, orderBy: { sortOrder: "asc" } }),
    prisma.taxRate.findMany({ where: { active: true, appliesTo: "sales" }, orderBy: { name: "asc" } }),
    getSetting(prisma, "crm.rules"),
    opp.deal ? paymentBadgeForDeal(actor, opp.deal.id) : Promise.resolve(null),
    opp.deal && !opp.deal.cancelledAt ? dealInvoices(actor, opp.deal.id) : Promise.resolve(null),
  ]);
  const contacts = opp.company.contacts.map((c) => ({
    id: c.id,
    name: `${c.name}${c.isDecisionMaker ? " (decision-maker)" : ""}`,
  }));
  // E-79: progress and the next step follow the board stages; a record in a stage that is off the board sits in its column.
  const position = BOARD_STAGES.indexOf(boardStage(opp.stage));
  const nextStage = open ? BOARD_STAGES[position + 1] : undefined;
  const readiness = nextStage ? checkStageMove(opp.stage, nextStage, facts) : null;
  // E-83: Mark won starts from the proposal the client said yes to — its lines and its value before tax.
  const quoted = proposalForWon(opp.proposals);
  // E-92: revisions read as "New proposal 1, 2, …".
  const proposalNo = proposalSeqs(opp.proposals);
  const wonLines =
    quoted?.lines.map((l) => ({
      description: l.description,
      quantity: l.quantity.toString(),
      unitPrice: l.unitPrice.toString(),
      catalogItemId: l.catalogItemId && catalog.some((c) => c.id === l.catalogItemId) ? l.catalogItemId : undefined,
    })) ?? [];
  const wonValue = quoted
    ? quoted.subtotal.minus(quoted.discountAmount).toFixed(2)
    : (opp.potentialValue?.toString() ?? "");
  const defaultValidUntil = addDaysToKey(toDateKey(new Date(), TIME_ZONE), rules.defaultProposalValidityDays);
  const catalogOptions = catalog.map((c) => ({
    id: c.id,
    name: c.name,
    unitPrice: c.unitPrice?.toString() ?? null,
    isRecurring: c.isRecurring,
  }));

  return (
    <>
      <PageHeader
        eyebrow={`CRM · ${opp.number}`}
        title={opp.company.name}
        description={opp.title}
        icon="briefcase"
        accent="crm"
      >
        <div className="flex flex-wrap items-center gap-2">
          <Badge className="bg-hero-foreground/10 text-hero-foreground">{stageLabel(opp.stage)}</Badge>
          {opp.type !== "new_business" && (
            <Badge className="bg-hero-foreground/10 text-hero-foreground">{opp.type}</Badge>
          )}
          {badge && <Badge className="bg-hero-foreground/10 text-hero-foreground">Payment: {badge}</Badge>}
        </div>
      </PageHeader>
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        <Link href="/crm" className="text-sm text-muted-foreground hover:text-foreground">
          ← Pipeline
        </Link>
        {created && (
          <Callout tone="success" role="status">
            Lead added. First contact is due {lead ? formatDateTime(lead.firstContactDueAt) : "within 1 working day"}.
          </Callout>
        )}
        {!canEdit && <Callout tone="info">Read-only — only Sales and the Owner change projects (CRM-S14).</Callout>}
        {opp.reopenedFromId && (
          <Callout tone="info">
            Reopened from a lost project —{" "}
            <Link href={`/crm/opportunities/${opp.reopenedFromId}`} className="underline">
              see its history
            </Link>
            .
          </Callout>
        )}

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <Card className="lg:col-span-2">
            <CardHeader title="Summary" />
            <dl className="grid grid-cols-1 gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-xs text-muted-foreground">Value</dt>
                <dd>{opp.potentialValue ? formatMoney(opp.potentialValue, opp.currency) : "—"}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Expected close</dt>
                <dd>{opp.expectedCloseDate ? formatDate(opp.expectedCloseDate, "UTC") : "—"}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Owner</dt>
                <dd>{opp.owner.name}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Business units</dt>
                <dd>
                  {[opp.businessUnitId, ...opp.extraUnitIds]
                    .map((id) => units.find((u) => u.id === id)?.name)
                    .filter(Boolean)
                    .join(", ") || "—"}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Next action</dt>
                <dd>
                  {opp.nextAction ?? "—"}
                  {opp.nextActionDueAt && (
                    <span className="ml-2">
                      <StatusBadge tone={dueTone(opp.nextActionDueAt)}>
                        {formatDateTime(opp.nextActionDueAt)}
                      </StatusBadge>
                    </span>
                  )}
                </dd>
              </div>
            </dl>
            {opp.requirement && <p className="mt-4 text-sm whitespace-pre-line">{opp.requirement}</p>}
            {opp.stage === "LOST" && (
              <Callout tone="neutral" className="mt-4" title={`Lost — ${lostReason?.label ?? ""}`}>
                {opp.lostNotes}
                {opp.reengageAt ? ` · re-engage ${formatDate(opp.reengageAt, "UTC")}` : ""}
              </Callout>
            )}
            {opp.deal && (
              <Callout tone="success" className="mt-4" title={`Won — ${opp.deal.number}`}>
                {formatMoney(opp.deal.finalValue, opp.deal.currency)} · {opp.deal.paymentTerms.replace(/_/g, "/")} ·{" "}
                {opp.deal.lines.map((l) => l.description).join(", ")}
              </Callout>
            )}
          </Card>
          <Card>
            <CardHeader title="Stage" description="Exit criteria are checked by the server (CRM-EXIT)" />
            <ol className="flex flex-col gap-1 text-sm">
              {BOARD_STAGES.map((s, i) => {
                // Won and lost records have passed every board stage.
                const done = !open || i < position;
                const here = open && i === position;
                return (
                  <li key={s} className={here ? "font-semibold" : done ? "text-muted-foreground" : ""}>
                    {here ? "● " : done ? "✓ " : "○ "}
                    {STAGE_LABELS[s]}
                  </li>
                );
              })}
            </ol>
            {readiness && nextStage && (
              <div className="mt-4 text-sm">
                <p className="font-medium">To reach {STAGE_LABELS[nextStage]}:</p>
                {readiness.missing.length === 0 ? (
                  <p className="text-muted-foreground">Ready — move it on the pipeline board.</p>
                ) : canEdit ? (
                  <MissingChecklist items={readiness.missing} />
                ) : (
                  <ul className="mt-1 list-disc pl-5 text-muted-foreground">
                    {readiness.missing.map((m) => (
                      <li key={m.key}>{m.message}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </Card>
        </div>

        {canEdit && open && (
          <>
            <Disclosure id="log-activity" title="Log an activity (call, meeting, visit, email, WhatsApp)" defaultOpen>
              <ActivityForm
                companyId={opp.companyId}
                opportunityId={opp.id}
                contacts={opp.company.contacts.map((c) => ({ id: c.id, name: c.name }))}
              />
            </Disclosure>
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
              <Card id="qualification" className="scroll-mt-24">
                <CardHeader
                  title="Qualification"
                  description="Need, budget, decision-maker, timeline — all four, and the potential value and expected close under Edit details, to reach Qualified"
                />
                <QualificationForm
                  id={opp.id}
                  version={opp.version}
                  values={{
                    needKnown: opp.needKnown,
                    needText: opp.needText ?? "",
                    budgetKnown: opp.budgetKnown,
                    budgetText: opp.budgetText ?? "",
                    decisionMakerKnown: opp.decisionMakerKnown,
                    decisionMakerText: opp.decisionMakerText ?? "",
                    timelineKnown: opp.timelineKnown,
                    timelineText: opp.timelineText ?? "",
                  }}
                />
              </Card>
              <Card>
                <CardHeader title="Proposals" description="Versioned; the latest version counts" />
                {opp.proposals.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No proposal yet.</p>
                ) : (
                  <ul className="flex flex-col gap-2 text-sm">
                    {opp.proposals.map((p) => (
                      <li
                        key={p.id}
                        className="flex items-center justify-between gap-2 rounded-xl border border-border px-3 py-2"
                      >
                        <Link href={`/crm/proposals/${p.id}`} className="hover:underline">
                          {p.number} · {proposalLabel(proposalNo.get(p.id) ?? 1)}
                        </Link>
                        <span className="text-xs text-muted-foreground">
                          {formatMoney(p.amount, p.currency)} · {PROPOSAL_STATUS[p.status].label}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            </div>
            <Disclosure
              id="build-proposal"
              title={
                opp.proposals.length
                  ? "Build a new proposal (use Revise on a sent one to keep its history)"
                  : "Build a proposal from the service catalog"
              }
              icon="chevron"
            >
              <ProposalBuilder
                mode="create"
                opportunityId={opp.id}
                catalog={catalogOptions}
                taxRates={taxRates.map((t) => ({
                  id: t.id,
                  name: `${t.name} (${t.ratePct.toString()}%)${t.verified ? "" : " · verify"}`,
                }))}
                contacts={contacts}
                defaultValidUntil={defaultValidUntil}
              />
            </Disclosure>
            <Disclosure id="edit-details" title="Edit details" icon="chevron">
              <OpportunityFieldsForm
                id={opp.id}
                version={opp.version}
                users={users}
                units={units}
                contacts={contacts}
                values={{
                  title: opp.title,
                  requirement: opp.requirement ?? "",
                  potentialValue: opp.potentialValue?.toString() ?? "",
                  currency: opp.currency,
                  fxRate: opp.currency === "LKR" ? "" : opp.fxRate.toString(),
                  expectedCloseDate: opp.expectedCloseDate?.toISOString().slice(0, 10) ?? "",
                  ownerId: opp.ownerId,
                  nextAction: opp.nextAction ?? "",
                  nextActionDueAt: toLocalInput(opp.nextActionDueAt),
                  type: opp.type,
                  businessUnitId: opp.businessUnitId ?? "",
                  extraUnitIds: opp.extraUnitIds,
                  primaryContactId: opp.primaryContactId ?? "",
                }}
              />
            </Disclosure>
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
              <Disclosure id="mark-won" title="Mark won (payment terms required, contract optional)" icon="chevron">
                <WonForm
                  key={opp.version}
                  id={opp.id}
                  version={opp.version}
                  catalog={catalogOptions}
                  value={wonValue}
                  currency={quoted?.currency ?? opp.currency}
                  lines={wonLines}
                  source={quoted ? `${quoted.number} v${quoted.revision}` : null}
                />
              </Disclosure>
              <Disclosure title="Mark lost" icon="chevron">
                <LostForm
                  id={opp.id}
                  version={opp.version}
                  reasons={reasons.map((r) => ({ id: r.id, name: r.label }))}
                />
              </Disclosure>
            </div>
          </>
        )}
        {canEdit && opp.stage === "LOST" && <ReopenForm id={opp.id} />}

        {billing && (
          <Card>
            <CardHeader
              title="Invoices"
              description="Made from the payment terms when the deal was won. Issue one to give it its number and email it to the client, then file the client's payment slip; Finance is told and records the payment (E-80, E-85). Changes to an invoice go through Finance."
            />
            {opp.deal && (
              <p className="mb-3 text-sm">
                Deal value{" "}
                <span className="font-medium tabular-nums">{formatMoney(opp.deal.finalValue, opp.deal.currency)}</span>{" "}
                · {PAYMENT_TERMS[opp.deal.paymentTerms]?.label ?? opp.deal.paymentTerms}
              </p>
            )}
            {billing.invoices.length === 0 ? (
              <div className="flex flex-col gap-3 text-sm">
                <p className="text-muted-foreground">No invoice yet. Make them from the payment terms now.</p>
                {billing.canIssue && opp.deal && <CreateDealInvoicesForm dealId={opp.deal.id} opportunityId={opp.id} />}
              </div>
            ) : (
              <ul className="flex flex-col gap-3">
                {billing.invoices.map((inv) => {
                  const label = inv.number ?? `${inv.scheduleLabel ?? INVOICE_KIND_LABELS[inv.kind]} (draft)`;
                  return (
                    <li key={inv.id} className="flex flex-col gap-3 rounded-xl border border-border p-3 text-sm">
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                        <span>
                          <span className="font-medium">
                            {label}
                            {inv.number && inv.scheduleLabel ? ` · ${inv.scheduleLabel}` : ""}
                          </span>
                          <span className="block text-xs text-muted-foreground">
                            {INVOICE_KIND_LABELS[inv.kind]} · {formatMoney(inv.total, inv.currency)}
                            {inv.plannedIssue ? ` · to be issued ${inv.plannedIssue}` : ""} · due {inv.dueDate} ·{" "}
                            {inv.waitsForGoLive
                              ? inv.plannedIssue
                                ? "Waiting for its issue date"
                                : "Billed when the client accepts go-live, or on the issue date you set"
                              : (INVOICE_STATUS_LABELS[inv.status] ?? inv.status)}
                          </span>
                        </span>
                        <span className="flex flex-wrap items-center gap-2">
                          {inv.status !== "void" && (
                            <GeneratePdfButton
                              href={`/api/invoices/${inv.id}/pdf`}
                              label={inv.number ? "Print / save PDF" : "Preview the draft"}
                            />
                          )}
                          {billing.canIssue && inv.issuable && (
                            <IssueInvoiceForm id={inv.id} version={inv.version} label={label} opportunityId={opp.id} />
                          )}
                        </span>
                      </div>
                      {inv.slips.length > 0 && (
                        <ul className="flex flex-col gap-1 text-xs">
                          {inv.slips.map((s) => (
                            <li key={s.id}>
                              Payment slip:{" "}
                              <a
                                href={`/api/files/${s.id}`}
                                target="_blank"
                                rel="noreferrer"
                                className="underline underline-offset-4"
                              >
                                {s.name}
                              </a>{" "}
                              <span className="text-muted-foreground">· {s.on}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                      {billing.canIssue && inv.plannable && (
                        <InvoiceIssueDateForm
                          key={`${inv.id}-${inv.version}`}
                          invoiceId={inv.id}
                          version={inv.version}
                          issueOn={inv.plannedIssue ?? toDateKey(new Date(), TIME_ZONE)}
                          opportunityId={opp.id}
                          min={toDateKey(new Date(), TIME_ZONE)}
                        />
                      )}
                      {billing.canIssue && inv.takesSlip && inv.status !== "paid" && (
                        <PaymentSlipForm invoiceId={inv.id} opportunityId={opp.id} label={label} />
                      )}
                      {billing.canIssue && inv.fileId && inv.number && (
                        <Disclosure title={`Send ${inv.number} to the client`} icon="chevron">
                          <SendToClientForm
                            action={sendInvoiceToClientAction}
                            hidden={{ id: inv.id }}
                            email={billing.recipient.email}
                            phone={billing.recipient.phone}
                            what="invoice"
                          />
                        </Disclosure>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        )}

        <Card>
          <CardHeader title="Activity" />
          {opp.activities.length === 0 ? (
            <p className="text-sm text-muted-foreground">No activity yet — log the first contact.</p>
          ) : (
            <ul className="flex flex-col gap-3">
              {opp.activities.map((a) => (
                <li key={a.id} className="border-l-2 border-border pl-3 text-sm">
                  <p className="font-medium">
                    {a.type}: {a.subject} {a.twoWay && <Badge variant="outline">two-way</Badge>}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {formatDateTime(a.occurredAt)} · {a.owner.name}
                    {a.contact ? ` · with ${a.contact.name}` : ""}
                    {a.outcome ? ` · ${a.outcome}` : ""}
                  </p>
                  {a.notes && <p className="mt-1 whitespace-pre-line">{a.notes}</p>}
                  {a.nextAction && (
                    <p className="mt-1 text-xs">
                      Next: {a.nextAction}
                      {a.nextFollowUpAt ? ` · ${formatDateTime(a.nextFollowUpAt)}` : ""}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card>
          <CardHeader title="Stage history" />
          <ul className="flex flex-col gap-1 text-sm">
            {opp.stageChanges.map((s) => (
              <li key={s.id} className="text-muted-foreground">
                {formatDateTime(s.at)} — {s.fromStage ? `${STAGE_LABELS[s.fromStage]} → ` : ""}
                {STAGE_LABELS[s.toStage]}
                {s.note ? ` (${s.note})` : ""}
              </li>
            ))}
          </ul>
        </Card>
        {canEdit && opp.proposals.some((p) => p.status === "sent" || p.status === "viewed") && (
          <Card>
            <CardHeader title="Client decision on the latest proposal" />
            <div className="flex flex-wrap gap-2">
              {opp.proposals
                .filter((p) => p.status === "sent" || p.status === "viewed")
                .map((p) => (
                  <div key={p.id} className="flex gap-2">
                    <ProposalStep
                      id={p.id}
                      version={p.version}
                      step="accepted"
                      label={`Accepted (${proposalLabel(proposalNo.get(p.id) ?? 1).toLowerCase()})`}
                      variant="primary"
                    />
                    <ProposalStep id={p.id} version={p.version} step="rejected" label="Rejected" />
                  </div>
                ))}
            </div>
          </Card>
        )}
      </div>
    </>
  );
}
