import type { Metadata } from "next";
import Link from "next/link";
import { getRoute } from "@/config/modules";
import { requirePage } from "@/server/auth/next";
import { cashFlowForecast } from "@/server/services/finance/cashflow";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState } from "@/components/shared/empty-state";
import { Disclosure } from "@/components/shared/disclosure";
import { KpiTile } from "@/components/shared/kpi-tile";
import { BalanceChart } from "@/components/shared/balance-chart";
import { Card, CardHeader, TableWrap, td, th } from "@/components/ui/card";
import { Callout } from "@/components/ui/status";
import { TIME_ZONE } from "@/config/brand";
import { formatDate } from "@/lib/dates";
import { formatMoney, formatMoneyCompact } from "@/lib/money";
import { toDateKey } from "@/lib/workdays";
import { ForecastEntryForm, RemoveEntryForm } from "../forms";

export const metadata: Metadata = { title: getRoute("finance.cashflow").route.label };

export default async function CashFlowPage() {
  const actor = await requirePage("app", "finance.cashflow");
  const f = await cashFlowForecast(actor);
  const { route } = getRoute("finance.cashflow");
  const today = toDateKey(new Date(), TIME_ZONE);
  const totalIn = f.weeks.reduce((t, w) => t + Number(w.inflow), 0);
  const totalOut = f.weeks.reduce((t, w) => t + Number(w.outflow), 0);
  const negative = f.weeks.find((w) => Number(w.closing) < 0);

  return (
    <>
      <PageHeader
        eyebrow="Finance · Ch.05"
        title={route.label}
        description={route.purpose}
        icon="trending-up"
        accent="finance"
      />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        {f.accounts.length === 0 ? (
          <EmptyState icon="trending-up" title={route.emptyState.title} nextAction={route.emptyState.nextAction} />
        ) : (
          <>
            {negative && (
              <Callout
                tone="danger"
                role="alert"
                title={`Cash goes below zero in the week of ${formatDate(new Date(`${negative.fromKey}T12:00:00+05:30`))}`}
              >
                Chase receipts or move payments before then — the lowest point is {formatMoney(f.lowest.closing)}.
              </Callout>
            )}
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <KpiTile
                label="Cash now (LKR accounts)"
                value={formatMoneyCompact(f.opening)}
                href="/finance/payments?tab=bank"
                accent="finance"
              />
              <KpiTile
                label="Expected in (13 weeks)"
                value={formatMoneyCompact(totalIn)}
                hint="Invoices × collection probability"
                href="/finance/invoices"
                accent="finance"
              />
              <KpiTile
                label="Going out (13 weeks)"
                value={formatMoneyCompact(totalOut)}
                hint="Expenses, recurring, renewals, payroll"
                accent="finance"
              />
              <KpiTile
                label="Lowest point"
                value={formatMoneyCompact(f.lowest.closing)}
                hint={`Week of ${f.lowest.label}`}
                accent="finance"
                alert={Number(f.lowest.closing) < 0}
              />
            </div>
            {f.foreignAccounts.length > 0 && (
              <p className="text-sm text-muted-foreground">
                Not included (foreign currency):{" "}
                {f.foreignAccounts.map((a) => `${a.name} ${formatMoney(a.current, a.currency)}`).join(", ")}.
              </p>
            )}
            <Card>
              <CardHeader title="13-week forecast" />
              <BalanceChart
                points={f.weeks.map((w) => ({
                  key: w.key,
                  label: w.label,
                  closing: w.closing,
                  inflow: w.inflow,
                  outflow: w.outflow,
                }))}
              />
            </Card>
            <Card>
              <CardHeader title="Week by week" description="Open a week to see what is in it" />
              <TableWrap label="Weekly cash flow">
                <thead>
                  <tr>
                    <th className={th}>Week of</th>
                    <th className={th}>In</th>
                    <th className={th}>Out</th>
                    <th className={th}>Closing</th>
                  </tr>
                </thead>
                <tbody>
                  {f.weeks.map((w) => (
                    <tr key={w.key}>
                      <td className={td}>
                        <details>
                          <summary className="cursor-pointer whitespace-nowrap">
                            {w.label} ({w.items.length})
                          </summary>
                          <ul className="mt-2 flex flex-col gap-1 text-xs">
                            {w.items.map((i, n) => (
                              <li key={n}>
                                {i.href ? (
                                  <Link href={i.href} className="hover:underline">
                                    {i.label}
                                  </Link>
                                ) : (
                                  i.label
                                )}{" "}
                                <span className="text-muted-foreground tabular-nums">{formatMoney(i.amount)}</span>
                              </li>
                            ))}
                          </ul>
                        </details>
                      </td>
                      <td className={`${td} whitespace-nowrap tabular-nums`}>{formatMoney(w.inflow)}</td>
                      <td className={`${td} whitespace-nowrap tabular-nums`}>{formatMoney(w.outflow)}</td>
                      <td className={`${td} font-medium whitespace-nowrap tabular-nums`}>{formatMoney(w.closing)}</td>
                    </tr>
                  ))}
                </tbody>
              </TableWrap>
            </Card>
          </>
        )}
        <Card>
          <CardHeader
            title="Known movements the system can't see"
            description="Loan instalments, tax payments, capital injections — added to the forecast by hand"
          />
          {f.manual.length > 0 && (
            <ul className="mb-4 flex flex-col gap-2 text-sm">
              {f.manual.map((m) => (
                <li key={m.id} className="flex items-center justify-between gap-3">
                  <span>
                    {formatDate(m.date, "UTC")} · {m.label}
                  </span>
                  <span className="flex items-center gap-2 tabular-nums">
                    {m.direction === "inflow" ? "+" : "−"}
                    {formatMoney(m.amount)}
                    <RemoveEntryForm id={m.id} />
                  </span>
                </li>
              ))}
            </ul>
          )}
          <Disclosure title="Add a movement" icon="plus">
            <ForecastEntryForm today={today} />
          </Disclosure>
        </Card>
      </div>
    </>
  );
}
