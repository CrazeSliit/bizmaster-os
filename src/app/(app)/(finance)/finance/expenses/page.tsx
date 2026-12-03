import type { Metadata } from "next";
import Link from "next/link";
import { getRoute } from "@/config/modules";
import { requirePage } from "@/server/auth/next";
import {
  budgetVsActual,
  EXPENSE_TYPE_LABELS,
  expenseFormOptions,
  listExpenses,
  type ExpenseView,
} from "@/server/services/finance/expenses";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState } from "@/components/shared/empty-state";
import { Disclosure } from "@/components/shared/disclosure";
import { LinkTabs } from "@/components/shared/link-tabs";
import { Card, CardHeader, TableWrap, td, th } from "@/components/ui/card";
import { Field, Input } from "@/components/ui/form";
import { Button } from "@/components/ui/button";
import { StatusBadge, type Tone } from "@/components/ui/status";
import { TIME_ZONE } from "@/config/brand";
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { toDateKey } from "@/lib/workdays";
import { BudgetForm, DateStepForm, ExpenseForm, ReceiptForm, StepForm } from "../forms";

export const metadata: Metadata = { title: getRoute("finance.expenses").route.label };

const VIEWS: { key: ExpenseView; label: string }[] = [
  { key: "open", label: "To approve / pay" },
  { key: "receipt_pending", label: "Receipt pending" },
  { key: "paid", label: "Paid" },
  { key: "rejected", label: "Rejected / void" },
  { key: "all", label: "All" },
];

const STATUS: Record<string, { label: string; tone: Tone }> = {
  draft: { label: "Draft", tone: "neutral" },
  pending_approval: { label: "Awaiting approval", tone: "info" },
  approved: { label: "Approved — to pay", tone: "warning" },
  paid: { label: "Paid", tone: "success" },
  rejected: { label: "Rejected", tone: "danger" },
  void: { label: "Void", tone: "neutral" },
};

export default async function ExpensesPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string; q?: string; month?: string; focus?: string }>;
}) {
  const actor = await requirePage("app", "finance.expenses");
  const sp = await searchParams;
  const view = VIEWS.find((v) => v.key === sp.view)?.key ?? "open";
  const today = toDateKey(new Date(), TIME_ZONE);
  const month = sp.month && /^\d{4}-\d{2}$/.test(sp.month) ? sp.month : today.slice(0, 7);
  const full = actor.access.finance === "full";
  const canPay = actor.isOwner || actor.roleKeys.includes("finance");
  const [rows, options, budget] = await Promise.all([
    listExpenses(actor, { view, q: sp.q, month: sp.month }),
    expenseFormOptions(actor),
    budgetVsActual(actor, Number(month.slice(0, 4)), Number(month.slice(5, 7))),
  ]);
  const { route } = getRoute("finance.expenses");

  return (
    <>
      <PageHeader
        eyebrow="Finance · Ch.05"
        title={route.label}
        description={route.purpose}
        icon="banknote"
        accent="finance"
      />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        <Disclosure title="Record an expense" icon="plus">
          <p className="mb-4 text-sm text-muted-foreground">
            Every expense needs a date, category, vendor, amount, payment method, responsible person, receipt and
            approval (FIN-08). Approval is routed by amount, new vendor and budget (FIN-09).{" "}
            <Link href="/vendors" className="underline">
              Add a vendor
            </Link>{" "}
            first if it&apos;s new.
          </p>
          <ExpenseForm
            categories={options.categories}
            vendors={options.vendors}
            users={options.users}
            me={actor.userId}
            today={today}
          />
        </Disclosure>
        <LinkTabs
          label="Expense views"
          current={view}
          items={VIEWS.map((v) => ({ key: v.key, label: v.label, href: `/finance/expenses?view=${v.key}` }))}
        />
        <form method="get" className="flex flex-wrap items-end gap-3" aria-label="Search expenses">
          <input type="hidden" name="view" value={view} />
          <Field label="Search" htmlFor="q" className="min-w-56 flex-1">
            <Input id="q" name="q" defaultValue={sp.q} placeholder="Payee, description or EXP number" />
          </Field>
          <Field label="Month" htmlFor="month">
            <Input id="month" name="month" type="month" defaultValue={sp.month} />
          </Field>
          <Button type="submit" variant="outline">
            Filter
          </Button>
        </form>
        {rows.length === 0 ? (
          <EmptyState
            icon="banknote"
            title={view === "open" ? "Nothing to approve or pay." : route.emptyState.title}
            nextAction={route.emptyState.nextAction}
          />
        ) : (
          <div className="flex flex-col gap-3">
            {rows.map((e) => (
              <Card key={e.id} id={e.id} className={sp.focus === e.id ? "ring-2 ring-ring" : undefined}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="font-semibold">
                      {e.number} · {e.payeeName}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {formatDate(e.date, "UTC")} · {e.category.name} · {EXPENSE_TYPE_LABELS[e.type]} ·{" "}
                      {e.paymentMethod} · {e.responsible.name}
                    </p>
                    <p className="mt-1 text-sm">{e.description}</p>
                  </div>
                  <div className="flex flex-col items-end gap-1">
                    <span className="font-semibold tabular-nums">{formatMoney(e.amount, e.currency)}</span>
                    {e.currency !== "LKR" && (
                      <span className="text-xs text-muted-foreground">{formatMoney(e.baseAmount)}</span>
                    )}
                    <StatusBadge tone={STATUS[e.status].tone}>{STATUS[e.status].label}</StatusBadge>
                    {e.receiptFileId ? (
                      <a href={`/api/files/${e.receiptFileId}`} className="text-xs underline">
                        Receipt
                      </a>
                    ) : (
                      !["void", "rejected"].includes(e.status) && (
                        <StatusBadge tone="warning">Receipt pending</StatusBadge>
                      )
                    )}
                  </div>
                </div>
                {!["void", "rejected"].includes(e.status) && (
                  <div className="mt-3 grid grid-cols-1 gap-3 lg:grid-cols-3">
                    {!e.receiptFileId && <ReceiptForm id={e.id} />}
                    {e.status === "approved" && canPay && (
                      <DateStepForm
                        kind="expense"
                        id={e.id}
                        version={e.version}
                        step="paid"
                        label="Mark paid"
                        today={today}
                        field="paidOn"
                      />
                    )}
                    {full && e.status !== "paid" && (
                      <Disclosure title="Void" icon="chevron">
                        <StepForm
                          kind="expense"
                          id={e.id}
                          version={e.version}
                          step="void"
                          label="Void expense"
                          variant="destructive"
                          reason="Reason"
                        />
                      </Disclosure>
                    )}
                  </div>
                )}
              </Card>
            ))}
          </div>
        )}
        <Card>
          <CardHeader
            title={`Budget vs actual — ${month}`}
            description="Approved and paid expenses against each category's monthly budget (FIN-15); within budget is a routing rule for approvals"
          />
          <TableWrap label="Budget vs actual">
            <thead>
              <tr>
                <th className={th}>Category</th>
                <th className={th}>Budget</th>
                <th className={th}>Actual</th>
                <th className={th}>Left</th>
              </tr>
            </thead>
            <tbody>
              {budget
                .filter((b) => b.budget || !b.actual.isZero())
                .map((b) => {
                  const left = b.budget ? b.budget.minus(b.actual) : null;
                  return (
                    <tr key={b.category.id}>
                      <td className={td}>{b.category.name}</td>
                      <td className={`${td} tabular-nums`}>{b.budget ? formatMoney(b.budget) : "—"}</td>
                      <td className={`${td} tabular-nums`}>{formatMoney(b.actual)}</td>
                      <td className={`${td} tabular-nums`}>
                        {left ? (
                          <StatusBadge tone={left.lt(0) ? "danger" : "success"}>{formatMoney(left)}</StatusBadge>
                        ) : (
                          "No budget"
                        )}
                      </td>
                    </tr>
                  );
                })}
            </tbody>
          </TableWrap>
          {full && (
            <div className="mt-4">
              <BudgetForm categories={options.categories} month={month} />
            </div>
          )}
        </Card>
      </div>
    </>
  );
}
