import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePage } from "@/server/auth/next";
import { NotFoundError } from "@/server/errors";
import { clientContactFor, getInvoice, invoiceFormOptions, paymentSlips } from "@/server/services/finance/invoices";
import { prisma } from "@/server/db";
import { SendToClientForm } from "@/components/shared/send-to-client";
import { financeSendInvoiceAction } from "../../actions";
import { PageHeader } from "@/components/shared/page-header";
import { Disclosure } from "@/components/shared/disclosure";
import { Card, CardHeader, TableWrap, td, th } from "@/components/ui/card";
import { Callout, StatusBadge, dueTone } from "@/components/ui/status";
import { formatDate, formatDateTime } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { INVOICE_STATUS } from "../../invoice-status";
import { CreditNoteForm, InvoiceForm, StepForm } from "../../forms";

export const metadata: Metadata = { title: "Invoice" };

export default async function InvoicePage({ params }: { params: Promise<{ id: string }> }) {
  const actor = await requirePage("app", "finance.invoice");
  const { id } = await params;
  let data;
  try {
    data = await getInvoice(actor, id);
  } catch (e) {
    if (e instanceof NotFoundError) notFound();
    throw e;
  }
  const { invoice: inv, outstanding, approval, tasks, creditFiles } = data;
  const editable = inv.status === "draft" || inv.status === "ready";
  const collectible = ["sent", "partly_paid", "overdue"].includes(inv.status);
  const status = INVOICE_STATUS[inv.status];
  const deal = inv.dealId
    ? await prisma.deal.findUnique({ where: { id: inv.dealId }, select: { opportunityId: true } })
    : null;
  const [options, slips, recipient] = await Promise.all([
    editable ? invoiceFormOptions(actor) : Promise.resolve(null),
    paymentSlips(actor, id),
    clientContactFor(inv.companyId, deal?.opportunityId),
  ]);
  const pendingApproval = approval?.status === "pending";

  return (
    <>
      <PageHeader
        eyebrow={`Finance · ${inv.number ?? "Draft invoice"}`}
        title={inv.company.name}
        description={inv.scheduleLabel ?? undefined}
        icon="receipt"
        accent="finance"
      />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        <div className="flex flex-wrap gap-4 text-sm">
          <Link href="/finance/invoices" className="text-muted-foreground hover:text-foreground">
            ← Invoices
          </Link>
          <Link href={`/crm/companies/${inv.companyId}`} className="text-muted-foreground hover:text-foreground">
            Client record
          </Link>
          {inv.renewalId && (
            <Link href={`/renewals/${inv.renewalId}`} className="text-muted-foreground hover:text-foreground">
              Renewal
            </Link>
          )}
        </div>
        {pendingApproval && (
          <Callout
            tone="info"
            title={approval.type === "write_off" ? "Write-off waiting for the Owner" : "Void waiting for the Owner"}
          >
            {inv.voidReason} — nothing changes until the Owner decides.
          </Callout>
        )}
        {inv.status === "void" && (
          <Callout tone="neutral" title="Void">
            {inv.voidReason}
          </Callout>
        )}
        {inv.status === "written_off" && (
          <Callout tone="neutral" title={`Written off ${inv.writtenOffAt ? formatDate(inv.writtenOffAt) : ""}`}>
            {inv.voidReason}
          </Callout>
        )}
        {!editable && !["void", "written_off"].includes(inv.status) && (
          <Callout tone="info">
            This invoice is issued and can&apos;t be edited. To correct it, issue a credit note and create a corrected
            invoice (FIN-S6).
          </Callout>
        )}

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <Card className="lg:col-span-2">
            <CardHeader
              title="Lines"
              description={
                inv.currency !== "LKR"
                  ? `${inv.currency} · 1 ${inv.currency} = LKR ${inv.fxRate.toString()} on the issue date`
                  : undefined
              }
            />
            <TableWrap label="Invoice lines">
              <thead>
                <tr>
                  <th className={th}>Description</th>
                  <th className={th}>Qty</th>
                  <th className={th}>Unit price</th>
                  <th className={th}>Tax</th>
                  <th className={th}>Amount</th>
                </tr>
              </thead>
              <tbody>
                {inv.lines.map((l) => (
                  <tr key={l.id}>
                    <td className={td}>{l.description}</td>
                    <td className={`${td} tabular-nums`}>{l.quantity.toString()}</td>
                    <td className={`${td} whitespace-nowrap tabular-nums`}>{formatMoney(l.unitPrice, inv.currency)}</td>
                    <td className={`${td} whitespace-nowrap tabular-nums`}>
                      {l.taxAmount.gt(0) ? formatMoney(l.taxAmount, inv.currency) : "—"}
                    </td>
                    <td className={`${td} whitespace-nowrap tabular-nums`}>{formatMoney(l.lineTotal, inv.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </TableWrap>
            <dl className="mt-4 ml-auto grid max-w-xs grid-cols-2 gap-y-1 text-sm tabular-nums">
              <dt className="text-muted-foreground">Subtotal</dt>
              <dd className="text-right">{formatMoney(inv.subtotal, inv.currency)}</dd>
              {inv.discountTotal.gt(0) && (
                <>
                  <dt className="text-muted-foreground">Discount</dt>
                  <dd className="text-right">−{formatMoney(inv.discountTotal, inv.currency)}</dd>
                </>
              )}
              <dt className="text-muted-foreground">Tax</dt>
              <dd className="text-right">{formatMoney(inv.taxTotal, inv.currency)}</dd>
              <dt className="font-semibold">Total</dt>
              <dd className="text-right font-semibold">{formatMoney(inv.total, inv.currency)}</dd>
              {inv.amountPaid.gt(0) && (
                <>
                  <dt className="text-muted-foreground">Paid</dt>
                  <dd className="text-right">−{formatMoney(inv.amountPaid, inv.currency)}</dd>
                </>
              )}
              {inv.creditApplied.gt(0) && (
                <>
                  <dt className="text-muted-foreground">Credited</dt>
                  <dd className="text-right">−{formatMoney(inv.creditApplied, inv.currency)}</dd>
                </>
              )}
              {!editable && (
                <>
                  <dt className="font-semibold">Balance</dt>
                  <dd className="text-right font-semibold">{formatMoney(outstanding, inv.currency)}</dd>
                </>
              )}
            </dl>
          </Card>
          <Card>
            <CardHeader title="Status" />
            <div className="flex flex-col gap-3 text-sm">
              <p>
                <StatusBadge tone={status.tone}>{status.label}</StatusBadge>
              </p>
              <p>
                <span className="text-xs text-muted-foreground">Issued</span>
                <br />
                {inv.issueDate ? formatDate(inv.issueDate, "UTC") : "On approval"}
              </p>
              <p>
                <span className="text-xs text-muted-foreground">Due</span>
                <br />
                <StatusBadge tone={collectible ? dueTone(inv.dueDate) : "neutral"}>
                  {formatDate(inv.dueDate, "UTC")}
                </StatusBadge>
              </p>
              <p>
                <span className="text-xs text-muted-foreground">Account owner</span>
                <br />
                {inv.owner.name}
              </p>
              {inv.nextAction && (
                <p>
                  <span className="text-xs text-muted-foreground">Next action</span>
                  <br />
                  {inv.nextAction}
                  {inv.nextActionDueAt ? ` · ${formatDateTime(inv.nextActionDueAt)}` : ""}
                </p>
              )}
              {inv.fileId && (
                <a href={`/api/files/${inv.fileId}`} className="font-medium underline underline-offset-4">
                  Download the invoice PDF
                </a>
              )}
              {inv.remindersSent > 0 && (
                <p className="text-xs text-muted-foreground">
                  {inv.remindersSent} reminder step{inv.remindersSent === 1 ? "" : "s"} so far
                </p>
              )}
            </div>
            <div className="mt-4 flex flex-col gap-2">
              {editable && (
                <StepForm
                  kind="invoice"
                  id={inv.id}
                  version={inv.version}
                  step="approve"
                  label="Approve (allocates the number)"
                  variant="primary"
                />
              )}
              {inv.status === "approved" && (
                <StepForm
                  kind="invoice"
                  id={inv.id}
                  version={inv.version}
                  step="send"
                  label="Generate PDF and send"
                  variant="primary"
                />
              )}
              {collectible && (
                <Link
                  href={`/finance/payments?company=${inv.companyId}`}
                  className="text-sm font-medium underline underline-offset-4"
                >
                  Record a payment
                </Link>
              )}
            </div>
          </Card>
        </div>

        {editable && options && (
          <Disclosure title="Edit the draft" icon="chevron" defaultOpen>
            <InvoiceForm
              mode="edit"
              companies={[]}
              catalog={options.catalog.map((c) => ({
                id: c.id,
                name: c.name,
                unitPrice: c.unitPrice?.toString() ?? null,
                isRecurring: c.isRecurring,
              }))}
              taxRates={options.taxRates.map((t) => ({
                id: t.id,
                name: `${t.name} (${t.ratePct.toString()}%)${t.verified ? "" : " · verify"}`,
              }))}
              values={{
                id: inv.id,
                version: inv.version,
                companyId: inv.companyId,
                dueDate: inv.dueDate.toISOString().slice(0, 10),
                currency: inv.currency,
                fxRate: inv.currency === "LKR" ? "" : inv.fxRate.toString(),
                discountPct: inv.subtotal.gt(0)
                  ? inv.discountTotal.times(100).dividedBy(inv.subtotal).toDecimalPlaces(2).toString()
                  : "0",
                scheduleLabel: inv.scheduleLabel ?? "",
                paymentInstructions: inv.paymentInstructions ?? "",
                notes: inv.notes ?? "",
                lines: inv.lines.map((l) => ({
                  description: l.description,
                  quantity: l.quantity.toString(),
                  unitPrice: l.unitPrice.toString(),
                  taxRateId: l.taxRateId ?? undefined,
                })),
              }}
            />
          </Disclosure>
        )}
        {editable && (
          <Disclosure title="Discard this draft" icon="chevron">
            <StepForm
              kind="invoice"
              id={inv.id}
              version={inv.version}
              step="discard"
              label="Discard draft"
              variant="destructive"
              reason="Why?"
            />
          </Disclosure>
        )}

        {!editable && !["void", "written_off"].includes(inv.status) && (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            {collectible && (
              <Disclosure title="Issue a credit note" icon="chevron">
                <CreditNoteForm id={inv.id} max={outstanding.toFixed(2)} currency={inv.currency} />
              </Disclosure>
            )}
            <Disclosure title="Create a corrected invoice" icon="chevron">
              <p className="mb-3 text-sm text-muted-foreground">
                Copies these lines into a new draft that says which invoice it replaces.
              </p>
              <StepForm kind="invoice" id={inv.id} step="duplicate" label="Create corrected draft" />
            </Disclosure>
            {!pendingApproval && inv.amountPaid.isZero() && inv.creditApplied.isZero() && (
              <Disclosure title="Void (Owner approval)" icon="chevron">
                <StepForm
                  kind="invoice"
                  id={inv.id}
                  step="void"
                  label="Ask the Owner to void it"
                  variant="destructive"
                  reason="Reason"
                />
              </Disclosure>
            )}
            {!pendingApproval && collectible && (
              <Disclosure title="Write off as bad debt (Owner approval)" icon="chevron">
                <StepForm
                  kind="invoice"
                  id={inv.id}
                  step="write_off"
                  label="Ask the Owner to write it off"
                  variant="destructive"
                  reason="Reason"
                />
              </Disclosure>
            )}
          </div>
        )}

        {/* E-93: send the issued invoice to the client by email or WhatsApp. */}
        {inv.fileId && inv.number && inv.status !== "void" && (
          <Card>
            <CardHeader
              title="Send to the client"
              description="Email attaches the PDF; WhatsApp sends a private link to it."
            />
            <SendToClientForm
              action={financeSendInvoiceAction}
              hidden={{ id: inv.id }}
              email={recipient.email}
              phone={recipient.phone}
              what="invoice"
            />
          </Card>
        )}

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader title="Payments" />
            {slips.length > 0 && (
              <div className="mb-4 rounded-xl border border-border p-3 text-sm">
                <p className="font-medium">Payment slips from the client (E-85)</p>
                <p className="text-xs text-muted-foreground">
                  Check each against the bank, then record the payment under Finance › Payments.
                </p>
                <ul className="mt-2 flex flex-col gap-1">
                  {slips.map((s) => (
                    <li key={s.id}>
                      <a
                        href={`/api/files/${s.id}`}
                        target="_blank"
                        rel="noreferrer"
                        className="underline underline-offset-4"
                      >
                        {s.fileName}
                      </a>
                      <span className="text-xs text-muted-foreground">
                        {" "}
                        · {s.uploadedBy?.name ?? "—"} · {formatDateTime(s.createdAt)}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {inv.allocations.length === 0 ? (
              <p className="text-sm text-muted-foreground">No payments yet.</p>
            ) : (
              <ul className="flex flex-col gap-2 text-sm">
                {inv.allocations.map((a) => (
                  <li key={a.id} className="flex justify-between gap-3">
                    <Link href={`/finance/payments?focus=${a.paymentId}`} className="hover:underline">
                      {a.payment.number} · {a.payment.method}
                      <span className="block text-xs text-muted-foreground">
                        {formatDate(a.payment.receivedOn, "UTC")}
                        {a.payment.reference ? ` · ${a.payment.reference}` : ""}
                        {!a.fxGainLoss.isZero()
                          ? ` · FX ${a.fxGainLoss.gt(0) ? "gain" : "loss"} ${formatMoney(a.fxGainLoss.abs())}`
                          : ""}
                      </span>
                    </Link>
                    <span className="tabular-nums">{formatMoney(a.amount, inv.currency)}</span>
                  </li>
                ))}
              </ul>
            )}
            {inv.creditNotes.length > 0 && (
              <>
                <h3 className="mt-5 mb-2 text-sm font-semibold">Credit notes</h3>
                <ul className="flex flex-col gap-2 text-sm">
                  {inv.creditNotes.map((c) => {
                    const file = creditFiles.find((f) => f.relatedEntityId === c.id);
                    return (
                      <li key={c.id} className="flex justify-between gap-3">
                        <span>
                          {file ? (
                            <a href={`/api/files/${file.id}`} className="underline">
                              {c.number}
                            </a>
                          ) : (
                            c.number
                          )}
                          <span className="block text-xs text-muted-foreground">{c.reason}</span>
                        </span>
                        <span className="tabular-nums">−{formatMoney(c.amount, c.currency)}</span>
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
          </Card>
          <Card>
            <CardHeader
              title="Collection tasks"
              description="Reminder schedule −3 / 0 / +7 / +14 / +30 days (FIN-04)"
            />
            {tasks.length === 0 ? (
              <p className="text-sm text-muted-foreground">No reminders yet.</p>
            ) : (
              <ul className="flex flex-col gap-2 text-sm">
                {tasks.map((t) => (
                  <li key={t.id} className="flex justify-between gap-3">
                    <span>
                      {t.title}
                      <span className="block text-xs text-muted-foreground">{t.owner?.name}</span>
                    </span>
                    <StatusBadge
                      tone={t.status === "done" ? "success" : t.status === "cancelled" ? "neutral" : dueTone(t.dueAt)}
                    >
                      {t.status === "done"
                        ? "Done"
                        : t.status === "cancelled"
                          ? "Cancelled"
                          : t.dueAt
                            ? formatDate(t.dueAt)
                            : "Open"}
                    </StatusBadge>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}
