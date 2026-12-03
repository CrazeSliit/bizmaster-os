import type { Metadata } from "next";
import Link from "next/link";
import { getRoute } from "@/config/modules";
import { requirePage } from "@/server/auth/next";
import { prisma } from "@/server/db";
import { listPayments, listRefunds, openInvoicesByCompany, type PaymentView } from "@/server/services/finance/payments";
import { bankOverview, DEFAULT_MAPPING } from "@/server/services/finance/bank";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState } from "@/components/shared/empty-state";
import { Disclosure } from "@/components/shared/disclosure";
import { LinkTabs } from "@/components/shared/link-tabs";
import { Card, CardHeader, TableWrap, td, th } from "@/components/ui/card";
import { Field, Input } from "@/components/ui/form";
import { Button } from "@/components/ui/button";
import { Callout, StatusBadge } from "@/components/ui/status";
import { TIME_ZONE } from "@/config/brand";
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { toDateKey } from "@/lib/workdays";
import {
  ApplyCreditForm,
  BankAccountForm,
  BankBalanceForm,
  BankMatchForm,
  DateStepForm,
  PaymentForm,
  RefundForm,
  StepForm,
  StatementImportForm,
} from "../forms";

export const metadata: Metadata = { title: getRoute("finance.payments").route.label };

const VIEWS: { key: PaymentView; label: string }[] = [
  { key: "all", label: "All payments" },
  { key: "cheques", label: "Cheques to realise" },
  { key: "credit", label: "Client credit" },
  { key: "unreconciled", label: "Not on a statement" },
  { key: "bounced", label: "Bounced" },
];

export default async function PaymentsPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; view?: string; q?: string; company?: string; focus?: string }>;
}) {
  const actor = await requirePage("app", "finance.payments");
  const sp = await searchParams;
  const tab = sp.tab === "bank" ? "bank" : sp.tab === "refunds" ? "refunds" : "payments";
  const { route } = getRoute("finance.payments");
  const today = toDateKey(new Date(), TIME_ZONE);
  const canRecord = actor.isOwner || actor.roleKeys.includes("finance");

  return (
    <>
      <PageHeader
        eyebrow="Finance · Ch.05"
        title={route.label}
        description={route.purpose}
        icon="wallet"
        accent="finance"
      />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        <LinkTabs
          label="Payments sections"
          current={tab}
          items={[
            { key: "payments", label: "Payments", href: "/finance/payments" },
            { key: "bank", label: "Bank reconciliation", href: "/finance/payments?tab=bank" },
            { key: "refunds", label: "Refunds", href: "/finance/payments?tab=refunds" },
          ]}
        />
        {!canRecord && (
          <Callout tone="info">Only Finance or an Owner records money (P-4). You can view payments.</Callout>
        )}
        {tab === "payments" && <PaymentsTab actorCanRecord={canRecord} sp={sp} today={today} actor={actor} />}
        {tab === "bank" && <BankTab canRecord={canRecord} today={today} actor={actor} />}
        {tab === "refunds" && <RefundsTab canRecord={canRecord} today={today} actor={actor} />}
      </div>
    </>
  );
}

type Actor = Awaited<ReturnType<typeof requirePage>>;

async function PaymentsTab({
  actorCanRecord,
  sp,
  today,
  actor,
}: {
  actorCanRecord: boolean;
  sp: { view?: string; q?: string; company?: string; focus?: string };
  today: string;
  actor: Actor;
}) {
  const view = VIEWS.find((v) => v.key === sp.view)?.key ?? "all";
  const [rows, open, companies] = await Promise.all([
    listPayments(actor, { view, q: sp.q }),
    openInvoicesByCompany(actor),
    prisma.company.findMany({
      where: { deletedAt: null },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
      take: 1000,
    }),
  ]);
  const { route } = getRoute("finance.payments");
  return (
    <>
      {actorCanRecord && (
        <Disclosure title="Record a payment" icon="plus" defaultOpen={!!sp.company}>
          <p className="mb-4 text-sm text-muted-foreground">
            Recorded by hand with a 2FA confirmation — never automatically (FIN-05). One payment can settle several
            invoices; what&apos;s left becomes the client&apos;s credit.
          </p>
          <PaymentForm companies={open} allCompanies={companies} today={today} presetCompanyId={sp.company} />
        </Disclosure>
      )}
      <LinkTabs
        label="Payment views"
        current={view}
        items={VIEWS.map((v) => ({ key: v.key, label: v.label, href: `/finance/payments?view=${v.key}` }))}
      />
      <form method="get" className="flex flex-wrap items-end gap-3" aria-label="Search payments">
        <input type="hidden" name="view" value={view} />
        <Field label="Search" htmlFor="q" className="min-w-56 flex-1">
          <Input id="q" name="q" defaultValue={sp.q} placeholder="Receipt number, reference or client" />
        </Field>
        <Button type="submit" variant="outline">
          Search
        </Button>
      </form>
      {rows.length === 0 ? (
        <EmptyState icon="wallet" title={route.emptyState.title} nextAction={route.emptyState.nextAction} />
      ) : (
        <div className="flex flex-col gap-3">
          {rows.map((p) => {
            const openForClient = open.find((c) => c.id === p.companyId)?.invoices ?? [];
            return (
              <Card key={p.id} id={p.id} className={sp.focus === p.id ? "ring-2 ring-ring" : undefined}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="font-semibold">
                      {p.number} · {p.company.name}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {formatDate(p.receivedOn, "UTC")} · {p.method}
                      {p.reference ? ` · ${p.reference}` : ""}
                      {p.reconciledAt ? " · reconciled" : ""}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold tabular-nums">{formatMoney(p.amount, p.currency)}</span>
                    <StatusBadge
                      tone={
                        p.status === "bounced"
                          ? "danger"
                          : p.status === "recorded" && p.method === "cheque"
                            ? "warning"
                            : "success"
                      }
                    >
                      {p.status === "recorded" && p.method === "cheque" ? "Cheque not realised" : p.status}
                    </StatusBadge>
                  </div>
                </div>
                {p.allocations.length > 0 && (
                  <ul className="mt-2 flex flex-wrap gap-2 text-xs">
                    {p.allocations.map((a) => (
                      <li key={a.id}>
                        <Link
                          href={`/finance/invoices/${a.invoice.id}`}
                          className="rounded-full border border-border px-2 py-0.5 hover:bg-muted"
                        >
                          {a.invoice.number}: {formatMoney(a.amount, a.invoice.currency)}
                          {!a.fxGainLoss.isZero() ? ` (FX ${formatMoney(a.fxGainLoss)})` : ""}
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
                {p.unallocated.gt(0) && p.status !== "bounced" && (
                  <p className="mt-2 text-sm">Client credit: {formatMoney(p.unallocated, p.currency)}</p>
                )}
                {actorCanRecord && p.status !== "bounced" && (
                  <div className="mt-3 grid grid-cols-1 gap-3 lg:grid-cols-2">
                    {p.method === "cheque" && p.status === "recorded" && (
                      <>
                        <Disclosure title="Cheque realised" icon="chevron">
                          <DateStepForm kind="payment" id={p.id} step="realised" label="Mark realised" today={today} />
                        </Disclosure>
                        <Disclosure title="Cheque bounced" icon="chevron">
                          <StepForm
                            kind="payment"
                            id={p.id}
                            step="bounced"
                            label="Reverse the payment"
                            variant="destructive"
                            reason="Bank's reason"
                          />
                        </Disclosure>
                      </>
                    )}
                    {p.unallocated.gt(0) && openForClient.length > 0 && (
                      <Disclosure title="Apply the credit to an invoice" icon="chevron">
                        <ApplyCreditForm id={p.id} invoices={openForClient} currency={p.currency} />
                      </Disclosure>
                    )}
                    {p.unallocated.gt(0) && (
                      <Disclosure title="Refund the credit (Owner approval)" icon="chevron">
                        <RefundForm id={p.id} currency={p.currency} />
                      </Disclosure>
                    )}
                  </div>
                )}
              </Card>
            );
          })}
        </div>
      )}
    </>
  );
}

async function BankTab({ canRecord, today, actor }: { canRecord: boolean; today: string; actor: Actor }) {
  if (!canRecord) return <Callout tone="info">Bank reconciliation is for Finance and the Owner.</Callout>;
  const b = await bankOverview(actor);
  const candidates = (amount: { gt(n: number): boolean; toFixed(n: number): string }) =>
    amount.gt(0)
      ? b.candidatePayments.map((p) => ({
          value: `payment:${p.id}`,
          label: `${p.number} · ${p.company.name} · ${formatMoney(p.amount, p.currency)} · ${formatDate(p.receivedOn, "UTC")}`,
        }))
      : b.candidateExpenses.map((e) => ({
          value: `expense:${e.id}`,
          label: `${e.number} · ${e.payeeName} · ${formatMoney(e.amount, e.currency)}`,
        }));
  return (
    <>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {b.accounts.map((a) => (
          <Card key={a.id}>
            <p className="font-semibold">{a.name}</p>
            <p className="text-xs text-muted-foreground">
              {a.bankName} ···· {a.accountLast4}
            </p>
            <p className="mt-2 text-xl font-semibold tabular-nums">{formatMoney(a.current, a.currency)}</p>
            <p className="text-xs text-muted-foreground">
              as of {formatDate(a.currentAsOf, "UTC")} (entered balance + imported lines)
            </p>
            <Disclosure title="Balance and CSV columns" icon="chevron" className="mt-3">
              <BankBalanceForm
                id={a.id}
                balance={a.balance.toFixed(2)}
                asOf={a.balanceAsOf.toISOString().slice(0, 10)}
                mapping={(a.csvMapping as Record<string, string | number | undefined>) ?? DEFAULT_MAPPING}
              />
            </Disclosure>
          </Card>
        ))}
      </div>
      <Disclosure title="Add a bank account" icon="plus" defaultOpen={b.accounts.length === 0}>
        <BankAccountForm today={today} />
      </Disclosure>
      {b.accounts.length > 0 && (
        <Card>
          <CardHeader
            title="Import a statement"
            description="Matched automatically by amount, date (± 5 days) and reference; anything ambiguous waits for you (FIN-12)"
          />
          <StatementImportForm accounts={b.accounts.map((a) => ({ id: a.id, name: `${a.name} (${a.bankName})` }))} />
        </Card>
      )}
      <Card>
        <CardHeader
          title={`Unmatched lines (${b.unmatched.length})`}
          description="Every line must match a payment or expense, or be marked as a bank charge / own transfer, before the month can close"
        />
        {b.unmatched.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing to reconcile.</p>
        ) : (
          <ul className="flex flex-col gap-4">
            {b.unmatched.map((t) => (
              <li key={t.id} className="rounded-xl border border-border p-3 text-sm">
                <div className="flex flex-wrap justify-between gap-2">
                  <span>
                    {formatDate(t.date, "UTC")} · {t.description}
                    {t.reference ? ` · ${t.reference}` : ""}
                    <span className="block text-xs text-muted-foreground">{t.bankAccount.name}</span>
                  </span>
                  <span className="font-semibold tabular-nums">{formatMoney(t.amount, t.bankAccount.currency)}</span>
                </div>
                <div className="mt-2 grid grid-cols-1 gap-3 lg:grid-cols-2">
                  <BankMatchForm id={t.id} candidates={candidates(t.amount)} />
                  <StepForm
                    kind="bank"
                    id={t.id}
                    step="ignore"
                    label="Reconcile without a record"
                    reason="What is it? (bank charge, own transfer …)"
                  />
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {b.recent.length > 0 && (
        <Card>
          <CardHeader title="Recently reconciled" />
          <TableWrap label="Reconciled bank lines">
            <thead>
              <tr>
                <th className={th}>Date</th>
                <th className={th}>Line</th>
                <th className={th}>Amount</th>
                <th className={th}>Status</th>
                <th className={th} />
              </tr>
            </thead>
            <tbody>
              {b.recent.map((t) => (
                <tr key={t.id}>
                  <td className={`${td} whitespace-nowrap`}>{formatDate(t.date, "UTC")}</td>
                  <td className={td}>{t.description}</td>
                  <td className={`${td} tabular-nums`}>{formatMoney(t.amount)}</td>
                  <td className={td}>
                    {t.status === "matched" ? (t.matchedPaymentId ? "Payment" : "Expense") : "Bank charge / transfer"}
                  </td>
                  <td className={td}>
                    <StepForm kind="bank" id={t.id} step="unmatch" label="Undo" variant="ghost" />
                  </td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
        </Card>
      )}
    </>
  );
}

async function RefundsTab({ canRecord, today, actor }: { canRecord: boolean; today: string; actor: Actor }) {
  const refunds = await listRefunds(actor);
  return refunds.length === 0 ? (
    <EmptyState icon="wallet" title="No refunds in progress." nextAction="Refund a client's credit from its payment." />
  ) : (
    <Card>
      <ul className="flex flex-col gap-3 text-sm">
        {refunds.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center justify-between gap-3">
            <span>
              {r.companyName} — {formatMoney(r.amount, r.currency)}
              <span className="block text-xs text-muted-foreground">{r.reason}</span>
            </span>
            {r.status === "pending_approval" ? (
              <StatusBadge tone="info">Waiting for the Owner</StatusBadge>
            ) : canRecord ? (
              <DateStepForm kind="payment" id={r.id} step="refund_paid" label="Mark refund paid" today={today} />
            ) : (
              <StatusBadge tone="success">Approved</StatusBadge>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}
