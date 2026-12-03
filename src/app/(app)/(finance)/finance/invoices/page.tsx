import type { Metadata } from "next";
import Link from "next/link";
import { getRoute } from "@/config/modules";
import { requirePage } from "@/server/auth/next";
import { invoiceFormOptions, listInvoices, outstandingOf, type InvoiceView } from "@/server/services/finance/invoices";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState } from "@/components/shared/empty-state";
import { Disclosure } from "@/components/shared/disclosure";
import { LinkTabs } from "@/components/shared/link-tabs";
import { Card, TableWrap, td, th } from "@/components/ui/card";
import { Field, Input } from "@/components/ui/form";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status";
import { TIME_ZONE } from "@/config/brand";
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { addDaysToKey, toDateKey } from "@/lib/workdays";
import { INVOICE_STATUS } from "../invoice-status";
import { InvoiceForm } from "../forms";

export const metadata: Metadata = { title: getRoute("finance.invoices").route.label };

const VIEWS: { key: InvoiceView; label: string }[] = [
  { key: "outstanding", label: "Outstanding" },
  { key: "draft", label: "Drafts" },
  { key: "overdue", label: "Overdue" },
  { key: "paid", label: "Paid" },
  { key: "closed", label: "Void / written off" },
  { key: "all", label: "All" },
];

export default async function InvoicesPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string; q?: string; company?: string }>;
}) {
  const actor = await requirePage("app", "finance.invoices");
  const sp = await searchParams;
  const view = VIEWS.find((v) => v.key === sp.view)?.key ?? (sp.company ? "all" : "outstanding");
  const [rows, options] = await Promise.all([
    listInvoices(actor, { view, q: sp.q, companyId: sp.company }),
    invoiceFormOptions(actor),
  ]);
  const { route } = getRoute("finance.invoices");
  const today = toDateKey(new Date(), TIME_ZONE);
  const qs = (v: string) => `/finance/invoices?view=${v}${sp.company ? `&company=${sp.company}` : ""}`;
  const companyName = sp.company ? options.companies.find((c) => c.id === sp.company)?.name : null;

  return (
    <>
      <PageHeader
        eyebrow="Finance · Ch.05"
        title={route.label}
        description={route.purpose}
        icon="receipt"
        accent="finance"
      />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        <Disclosure title="New invoice" icon="plus">
          <p className="mb-4 text-sm text-muted-foreground">
            Deal, milestone and client-renewal invoices are drafted automatically — use this for anything else.
          </p>
          <InvoiceForm
            mode="create"
            companies={options.companies.map((c) => ({
              id: c.id,
              name: c.isClient ? c.name : `${c.name} (not yet a client)`,
            }))}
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
              companyId: sp.company ?? "",
              dueDate: addDaysToKey(today, options.settings.defaultDueDays),
              currency: "LKR",
              fxRate: "",
              discountPct: "0",
              scheduleLabel: "",
              paymentInstructions: options.settings.paymentInstructions,
              notes: "",
              lines: [],
            }}
          />
        </Disclosure>
        <LinkTabs
          label="Invoice views"
          current={view}
          items={VIEWS.map((v) => ({ key: v.key, label: v.label, href: qs(v.key) }))}
        />
        <form method="get" className="flex flex-wrap items-end gap-3" aria-label="Search invoices">
          <input type="hidden" name="view" value={view} />
          {sp.company && <input type="hidden" name="company" value={sp.company} />}
          <Field label="Search" htmlFor="q" className="min-w-56 flex-1">
            <Input id="q" name="q" defaultValue={sp.q} placeholder="INV number or client" />
          </Field>
          <Button type="submit" variant="outline">
            Search
          </Button>
        </form>
        {companyName && (
          <p className="text-sm text-muted-foreground">
            Showing {companyName} only ·{" "}
            <Link href={`/finance/invoices?view=${view}`} className="underline">
              all clients
            </Link>
          </p>
        )}
        {rows.length === 0 ? (
          <EmptyState
            icon="receipt"
            title={view === "outstanding" ? "Nothing outstanding." : route.emptyState.title}
            nextAction={route.emptyState.nextAction}
          />
        ) : (
          <Card>
            <TableWrap label="Invoices">
              <thead>
                <tr>
                  <th className={th}>Invoice</th>
                  <th className={th}>Status</th>
                  <th className={th}>Total</th>
                  <th className={th}>Balance</th>
                  <th className={th}>Due</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((i) => {
                  const bal = outstandingOf(i);
                  return (
                    <tr key={i.id}>
                      <td className={td}>
                        <Link href={`/finance/invoices/${i.id}`} className="font-medium hover:underline">
                          {i.number ?? "Draft"}
                        </Link>
                        <span className="block text-xs text-muted-foreground">
                          {i.company.name}
                          {i.scheduleLabel ? ` · ${i.scheduleLabel}` : ""} · {i.owner.name}
                        </span>
                      </td>
                      <td className={td}>
                        <StatusBadge tone={INVOICE_STATUS[i.status].tone}>{INVOICE_STATUS[i.status].label}</StatusBadge>
                      </td>
                      <td className={`${td} whitespace-nowrap tabular-nums`}>{formatMoney(i.total, i.currency)}</td>
                      <td className={`${td} whitespace-nowrap tabular-nums`}>
                        {["void", "written_off", "draft", "ready"].includes(i.status)
                          ? "—"
                          : formatMoney(bal, i.currency)}
                      </td>
                      <td className={`${td} whitespace-nowrap`}>{formatDate(i.dueDate, "UTC")}</td>
                    </tr>
                  );
                })}
              </tbody>
            </TableWrap>
          </Card>
        )}
      </div>
    </>
  );
}
