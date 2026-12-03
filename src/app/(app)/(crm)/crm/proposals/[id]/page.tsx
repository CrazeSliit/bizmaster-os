import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePage } from "@/server/auth/next";
import { NotFoundError } from "@/server/errors";
import { prisma } from "@/server/db";
import { getProposal } from "@/server/services/crm/proposals";
import { PageHeader } from "@/components/shared/page-header";
import { Disclosure } from "@/components/shared/disclosure";
import { Card, CardHeader, TableWrap, td, th } from "@/components/ui/card";
import { Callout, StatusBadge, dueTone } from "@/components/ui/status";
import { formatDate, formatDateTime } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { proposalLabel } from "@/lib/crm";
import { SendToClientForm } from "@/components/shared/send-to-client";
import { sendProposalToClientAction } from "../../actions";
import { PROPOSAL_STATUS } from "../../proposal-status";
import { GeneratePdfButton } from "@/components/shared/pdf-button";
import { ProposalBuilder, ProposalStep } from "../../forms";

export const metadata: Metadata = { title: "Proposal" };

export default async function ProposalPage({ params }: { params: Promise<{ id: string }> }) {
  const actor = await requirePage("app", "crm.proposal");
  const { id } = await params;
  let data;
  try {
    data = await getProposal(actor, id);
  } catch (e) {
    if (e instanceof NotFoundError) notFound();
    throw e;
  }
  const { proposal: p, versions, rules, approval } = data;
  const opp = p.opportunity;
  const [catalog, taxRates] = await Promise.all([
    prisma.serviceCatalogItem.findMany({ where: { active: true }, orderBy: { sortOrder: "asc" } }),
    prisma.taxRate.findMany({ where: { active: true, appliesTo: "sales" }, orderBy: { name: "asc" } }),
  ]);
  const taxLabel = new Map(taxRates.map((t) => [t.id, `${t.name} ${t.ratePct.toString()}%`]));
  const latest = versions[versions.length - 1]?.id === p.id;
  const needsApproval = p.discountPct.gt(rules.discountApprovalPct);
  const discountCleared = !needsApproval || approval?.status === "approved";
  const decisionMaker = opp.company.contacts.find((c) => c.id === p.decisionMakerContactId);
  const status = PROPOSAL_STATUS[p.status];

  return (
    <>
      <PageHeader
        eyebrow={`CRM · ${p.number} · ${proposalLabel(versions.findIndex((v) => v.id === p.id) + 1)}`}
        title={opp.company.name}
        description={opp.title}
        icon="file-text"
        accent="crm"
      />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        <div className="flex flex-wrap gap-4 text-sm">
          <Link href="/crm/proposals" className="text-muted-foreground hover:text-foreground">
            ← Proposals
          </Link>
          <Link href={`/crm/opportunities/${opp.id}`} className="text-muted-foreground hover:text-foreground">
            Project {opp.number}
          </Link>
        </div>

        {p.status === "superseded" && (
          <Callout tone="neutral" title="Superseded">
            A newer version replaced this one (CRM-S4).{" "}
            {p.supersededById && (
              <Link href={`/crm/proposals/${p.supersededById}`} className="underline">
                Open the newer version
              </Link>
            )}
          </Callout>
        )}
        {p.status === "internal_review" && (
          <Callout tone="info" title="Waiting for the Owner">
            The {p.discountPct.toString()}% discount is above the {rules.discountApprovalPct}% threshold and needs
            approval before it can be sent (CRM-09).
          </Callout>
        )}
        {p.status === "draft" && needsApproval && approval?.status === "approved" && (
          <Callout tone="success">Discount approved — this proposal can be sent.</Callout>
        )}
        {p.status === "draft" && needsApproval && !discountCleared && (
          <Callout tone="warning">
            The {p.discountPct.toString()}% discount is above {rules.discountApprovalPct}% — request the Owner&apos;s
            approval before sending.
            {approval?.status === "rejected" ? " The last request was rejected." : ""}
          </Callout>
        )}
        {p.status === "expired" && (
          <Callout tone="warning">
            Expired on {formatDate(p.validUntil, "UTC")} — revise it with a new validity date to re-send.
          </Callout>
        )}

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <Card className="lg:col-span-2">
            <CardHeader
              title="Lines"
              description={`${p.currency}${p.currency !== "LKR" ? ` · rate ${p.fxRate.toString()} to LKR` : ""}`}
            />
            <TableWrap label="Proposal lines">
              <thead>
                <tr>
                  <th className={th}>Description</th>
                  <th className={th}>Qty</th>
                  <th className={th}>Unit price</th>
                  <th className={th}>Tax</th>
                  <th className={th}>Line total</th>
                </tr>
              </thead>
              <tbody>
                {p.lines.map((l) => (
                  <tr key={l.id}>
                    <td className={td}>
                      {l.description}
                      {l.isRecurring && (
                        <span className="block text-xs text-muted-foreground">
                          Recurring — becomes a renewal when won
                        </span>
                      )}
                    </td>
                    <td className={`${td} tabular-nums`}>{l.quantity.toString()}</td>
                    <td className={`${td} whitespace-nowrap tabular-nums`}>{formatMoney(l.unitPrice, p.currency)}</td>
                    <td className={`${td} whitespace-nowrap`}>
                      {l.taxRateId ? (taxLabel.get(l.taxRateId) ?? "—") : "—"}
                    </td>
                    <td className={`${td} whitespace-nowrap tabular-nums`}>{formatMoney(l.lineTotal, p.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </TableWrap>
            <dl className="mt-4 ml-auto grid max-w-xs grid-cols-2 gap-y-1 text-sm tabular-nums">
              <dt className="text-muted-foreground">Subtotal</dt>
              <dd className="text-right">{formatMoney(p.subtotal, p.currency)}</dd>
              {p.discountAmount.gt(0) && (
                <>
                  <dt className="text-muted-foreground">Discount {p.discountPct.toString()}%</dt>
                  <dd className="text-right">−{formatMoney(p.discountAmount, p.currency)}</dd>
                </>
              )}
              <dt className="text-muted-foreground">Tax</dt>
              <dd className="text-right">{formatMoney(p.taxTotal, p.currency)}</dd>
              <dt className="font-semibold">Total</dt>
              <dd className="text-right font-semibold">{formatMoney(p.amount, p.currency)}</dd>
            </dl>
          </Card>
          <Card>
            <CardHeader title="Status" />
            <div className="flex flex-col gap-3 text-sm">
              <p>
                <StatusBadge tone={status.tone}>{status.label}</StatusBadge>
              </p>
              <p>
                <span className="text-xs text-muted-foreground">Valid until</span>
                <br />
                {formatDate(p.validUntil, "UTC")}
              </p>
              <p>
                <span className="text-xs text-muted-foreground">Decision-maker</span>
                <br />
                {decisionMaker ? `${decisionMaker.name}${decisionMaker.email ? ` · ${decisionMaker.email}` : ""}` : "—"}
              </p>
              {p.sentAt && (
                <p>
                  <span className="text-xs text-muted-foreground">Sent</span>
                  <br />
                  {formatDateTime(p.sentAt)}
                </p>
              )}
              {(p.status === "sent" || p.status === "viewed") && p.followUpDueAt && (
                <p>
                  <span className="text-xs text-muted-foreground">Follow-up due (CRM-07)</span>
                  <br />
                  <StatusBadge tone={dueTone(p.followUpDueAt)}>{formatDateTime(p.followUpDueAt)}</StatusBadge>
                </p>
              )}
              {p.fileId && (
                <a href={`/api/files/${p.fileId}`} className="font-medium underline underline-offset-4">
                  Download {p.fileName}
                </a>
              )}
              {p.nextAction && (
                <p>
                  <span className="text-xs text-muted-foreground">Next action</span>
                  <br />
                  {p.nextAction}
                </p>
              )}
            </div>
            <div className="mt-4 flex flex-wrap gap-2">
              {p.status === "draft" && needsApproval && !discountCleared && (
                <ProposalStep
                  id={p.id}
                  version={p.version}
                  step="approval"
                  label="Request discount approval"
                  variant="primary"
                />
              )}
              {/* E-59: print or save the PDF (E-70) and send it yourself, then mark it sent — nothing is emailed. */}
              {p.status === "draft" && discountCleared && (
                <>
                  <GeneratePdfButton href={`/api/proposals/${p.id}/pdf`} label="Generate PDF" />
                  <ProposalStep id={p.id} version={p.version} step="send" label="Mark as sent" />
                </>
              )}
              {(p.status === "sent" || p.status === "viewed") && (
                <>
                  <ProposalStep
                    id={p.id}
                    version={p.version}
                    step="accepted"
                    label="Client accepted"
                    variant="primary"
                  />
                  <ProposalStep id={p.id} version={p.version} step="rejected" label="Client rejected" />
                </>
              )}
              {latest && p.status !== "draft" && p.status !== "internal_review" && p.status !== "superseded" && (
                <>
                  <ProposalStep
                    id={p.id}
                    version={p.version}
                    step="minor"
                    label={`${proposalLabel(versions.length + 1)} — small change`}
                  />
                  <ProposalStep
                    id={p.id}
                    version={p.version}
                    step="major"
                    label={`${proposalLabel(versions.length + 1)} — big change`}
                  />
                </>
              )}
            </div>
          </Card>
        </div>

        {/* E-93: send it to the client by email or WhatsApp. A draft is marked Sent when it goes. */}
        {(["sent", "viewed", "accepted"].includes(p.status) ||
          (p.status === "draft" && discountCleared && p.lines.length > 0)) && (
          <Card>
            <CardHeader
              title="Send to the client"
              description={
                p.status === "draft"
                  ? "Email attaches the PDF; WhatsApp sends a private link to it. Sending marks the proposal Sent and starts the follow-up clock."
                  : "Email attaches the PDF as it was sent; WhatsApp sends a private link to it."
              }
            />
            <SendToClientForm
              action={sendProposalToClientAction}
              hidden={{ id: p.id, version: String(p.version) }}
              email={decisionMaker?.email ?? opp.company.email}
              phone={decisionMaker?.whatsapp ?? decisionMaker?.phone ?? opp.company.phone}
              what="proposal"
            />
          </Card>
        )}

        {p.status === "draft" && (
          <Disclosure title="Edit this draft" icon="chevron" defaultOpen={p.lines.length === 0}>
            <ProposalBuilder
              mode="edit"
              proposal={{
                id: p.id,
                version: p.version,
                discountPct: p.discountPct.toString(),
                validUntil: p.validUntil.toISOString().slice(0, 10),
                currency: p.currency,
                fxRate: p.currency === "LKR" ? "" : p.fxRate.toString(),
                terms: p.terms ?? "",
                notes: p.notes ?? "",
                decisionMakerContactId: p.decisionMakerContactId ?? "",
                lines: p.lines.map((l) => ({
                  description: l.description,
                  quantity: l.quantity.toString(),
                  unitPrice: l.unitPrice.toString(),
                  catalogItemId: l.catalogItemId ?? undefined,
                  taxRateId: l.taxRateId ?? undefined,
                })),
              }}
              catalog={catalog.map((c) => ({
                id: c.id,
                name: c.name,
                unitPrice: c.unitPrice?.toString() ?? null,
                isRecurring: c.isRecurring,
              }))}
              taxRates={taxRates.map((t) => ({
                id: t.id,
                name: `${t.name} (${t.ratePct.toString()}%)${t.verified ? "" : " · verify"}`,
              }))}
              contacts={opp.company.contacts.map((c) => ({ id: c.id, name: c.name }))}
              defaultValidUntil={p.validUntil.toISOString().slice(0, 10)}
            />
          </Disclosure>
        )}

        {(p.terms || p.notes) && (
          <Card>
            <CardHeader title="Terms and notes" />
            {p.terms && <p className="text-sm whitespace-pre-line">{p.terms}</p>}
            {p.notes && <p className="mt-3 text-sm whitespace-pre-line text-muted-foreground">{p.notes}</p>}
          </Card>
        )}

        <Card>
          <CardHeader title="Proposals" description="Every new proposal made under this number, oldest first" />
          <ul className="flex flex-col gap-2 text-sm">
            {versions.map((v, i) => (
              <li key={v.id} className="flex flex-wrap items-center justify-between gap-2">
                {v.id === p.id ? (
                  <span className="font-semibold">{proposalLabel(i + 1)} (this one)</span>
                ) : (
                  <Link href={`/crm/proposals/${v.id}`} className="hover:underline">
                    {proposalLabel(i + 1)}
                  </Link>
                )}
                <span className="flex items-center gap-2 text-xs text-muted-foreground">
                  {formatMoney(v.amount, v.currency)}{" "}
                  <StatusBadge tone={PROPOSAL_STATUS[v.status].tone}>{PROPOSAL_STATUS[v.status].label}</StatusBadge>
                </span>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </>
  );
}
