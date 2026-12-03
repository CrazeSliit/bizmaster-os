import type { Metadata } from "next";
import Link from "next/link";
import { getRoute } from "@/config/modules";
import { requirePage } from "@/server/auth/next";
import { prisma } from "@/server/db";
import { receivables } from "@/server/services/finance/invoices";
import { managementPnl } from "@/server/services/finance/pnl";
import { listRecurring } from "@/server/services/finance/expenses";
import { readKpis } from "@/server/kpi/snapshots";
import { PageHeader } from "@/components/shared/page-header";
import { KpiTile } from "@/components/shared/kpi-tile";
import { LinkTabs } from "@/components/shared/link-tabs";
import { Card, CardHeader, TableWrap, td, th } from "@/components/ui/card";
import { StatusBadge } from "@/components/ui/status";
import { TIME_ZONE } from "@/config/brand";
import { formatDate } from "@/lib/dates";
import { formatMoney, formatMoneyCompact } from "@/lib/money";
import { dateOnly, periodContaining, periodFromKey, shiftPeriod } from "@/lib/periods";
import { addDaysToKey, toDateKey } from "@/lib/workdays";

export const metadata: Metadata = { title: getRoute("finance.home").route.label };

const LIVE_RENEWAL = ["active", "reviewing", "budget_confirmed", "payment_prepared", "due", "lapsed"] as const;

export default async function FinancePage({ searchParams }: { searchParams: Promise<{ period?: string }> }) {
  const actor = await requirePage("app", "finance.home");
  const sp = await searchParams;
  const now = new Date();
  const today = toDateKey(now, TIME_ZONE);
  const { route } = getRoute("finance.home");
  const full = actor.access.finance === "full";

  // DSH-S2: limited Finance (Admin/Ops) sees recurring commitments and renewals only.
  const [recurring, renewals] = await Promise.all([
    listRecurring(actor),
    prisma.renewalItem.findMany({
      where: {
        deletedAt: null,
        status: { in: [...LIVE_RENEWAL] },
        renewalDate: { lte: dateOnly(addDaysToKey(today, 30)) },
      },
      orderBy: { renewalDate: "asc" },
      take: 15,
    }),
  ]);
  const commitments = (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
      <Card>
        <CardHeader title="Recurring commitments" description="Raised automatically before each due date (FIN-S9)" />
        {recurring.filter((r) => r.active).length === 0 ? (
          <p className="text-sm text-muted-foreground">
            None yet —{" "}
            <Link href="/finance/recurring" className="underline">
              add rent and internet
            </Link>
            .
          </p>
        ) : (
          <ul className="flex flex-col gap-2 text-sm">
            {recurring
              .filter((r) => r.active)
              .slice(0, 10)
              .map((r) => (
                <li key={r.id} className="flex justify-between gap-3">
                  <span>
                    {r.name}
                    <span className="block text-xs text-muted-foreground">
                      {r.vendor.name} · {r.cycle}
                    </span>
                  </span>
                  <span className="text-right tabular-nums">
                    {formatMoney(r.amount, r.currency)}
                    <span className="block text-xs text-muted-foreground">due {formatDate(r.nextDueDate, "UTC")}</span>
                  </span>
                </li>
              ))}
          </ul>
        )}
      </Card>
      <Card>
        <CardHeader title="Renewals in the next 30 days" />
        {renewals.length === 0 ? (
          <p className="text-sm text-muted-foreground">No renewals due in the next 30 days.</p>
        ) : (
          <ul className="flex flex-col gap-2 text-sm">
            {renewals.map((r) => (
              <li key={r.id} className="flex justify-between gap-3">
                <Link href={`/renewals/${r.id}`} className="hover:underline">
                  {r.name}
                  <span className="block text-xs text-muted-foreground">{r.provider}</span>
                </Link>
                <span className="text-right tabular-nums">
                  {formatMoney(r.cost, r.currency)}
                  <span className="block">
                    <StatusBadge tone={r.status === "lapsed" ? "danger" : "warning"}>
                      {formatDate(r.renewalDate, "UTC")}
                    </StatusBadge>
                  </span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );

  if (!full) {
    return (
      <>
        <PageHeader
          eyebrow="Finance · Ch.05"
          title={route.label}
          description="Recurring costs and renewals you look after. Invoices, payments and the P&L are Finance's."
          icon="landmark"
          accent="finance"
        />
        <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">{commitments}</div>
      </>
    );
  }

  const current = periodContaining("month", now);
  const options = [
    current,
    shiftPeriod(current, -1),
    shiftPeriod(current, -2),
    periodContaining("quarter", now),
    periodContaining("year", now),
  ];
  let period = current;
  try {
    if (sp.period) period = periodFromKey(sp.period);
  } catch {
    period = current;
  }
  const [aging, pnl, kpis, dueSoon] = await Promise.all([
    receivables(actor, now),
    managementPnl(actor, period),
    readKpis(
      actor,
      [
        "finance.revenue",
        "finance.revenue_collected",
        "finance.expenses",
        "finance.net_position",
        "finance.outstanding",
        "finance.overdue",
      ],
      period,
      now,
    ),
    prisma.invoice.findMany({
      where: { status: { in: ["sent", "partly_paid", "overdue"] }, dueDate: { lte: dateOnly(addDaysToKey(today, 7)) } },
      include: { company: { select: { name: true } } },
      orderBy: { dueDate: "asc" },
      take: 10,
    }),
  ]);
  const k = (key: string) => kpis.find((x) => x.kpi.key === key)?.value;
  const buckets: [string, string][] = [
    ["Not yet due", aging.buckets.notDue],
    ["1–30 days late", aging.buckets.d0_30],
    ["31–60", aging.buckets.d31_60],
    ["61–90", aging.buckets.d61_90],
    ["90+", aging.buckets.d90],
  ];

  return (
    <>
      <PageHeader
        eyebrow="Finance · Ch.05"
        title={route.label}
        description={route.purpose}
        icon="landmark"
        accent="finance"
      />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        <LinkTabs
          label="Period"
          current={period.key}
          items={options.map((p) => ({
            key: p.key,
            label: p.label,
            href: p.key === current.key ? "/finance" : `/finance?period=${p.key}`,
          }))}
        />
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <KpiTile
            label="Revenue (invoiced)"
            value={formatMoneyCompact(k("finance.revenue") ?? 0)}
            hint={`Collected ${formatMoneyCompact(k("finance.revenue_collected") ?? 0)}`}
            href="/finance/invoices"
            accent="finance"
          />
          <KpiTile
            label="Expenses"
            value={formatMoneyCompact(k("finance.expenses") ?? 0)}
            href="/finance/expenses?view=all"
            accent="finance"
          />
          <KpiTile
            label="Net position"
            value={formatMoneyCompact(k("finance.net_position") ?? 0)}
            hint="Management P&L"
            accent="finance"
          />
          <KpiTile
            label="Outstanding"
            value={formatMoneyCompact(k("finance.outstanding") ?? 0)}
            hint={`Overdue ${formatMoneyCompact(k("finance.overdue") ?? 0)}`}
            href="/finance/invoices?view=outstanding"
            accent="finance"
            alert={Number(k("finance.overdue") ?? 0) > 0}
          />
        </div>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader
              title={`Management P&L — ${period.label}`}
              description="Decision view; the statutory books stay with the accountant (FIN-13)"
            />
            <dl className="grid grid-cols-[1fr_auto] gap-y-1.5 text-sm tabular-nums">
              <dt>Revenue (net of tax and credit notes)</dt>
              <dd className="text-right">{formatMoney(pnl.revenue)}</dd>
              {pnl.revenueByUnit.map((u) => (
                <div key={u.name} className="contents text-muted-foreground">
                  <dt className="pl-4">{u.name}</dt>
                  <dd className="text-right">{formatMoney(u.amount)}</dd>
                </div>
              ))}
              <dt>Direct costs</dt>
              <dd className="text-right">−{formatMoney(pnl.directCosts)}</dd>
              <dt className="font-semibold">Gross position</dt>
              <dd className="text-right font-semibold">{formatMoney(pnl.gross)}</dd>
              {pnl.expenses
                .filter((e) => !e.isDirect)
                .map((e) => (
                  <div key={e.name} className="contents text-muted-foreground">
                    <dt className="pl-4">{e.name}</dt>
                    <dd className="text-right">−{formatMoney(e.amount)}</dd>
                  </div>
                ))}
              <dt>Realised FX gain / loss</dt>
              <dd className="text-right">{formatMoney(pnl.fxGainLoss)}</dd>
              {Number(pnl.writtenOff) > 0 && (
                <>
                  <dt>Bad debts written off</dt>
                  <dd className="text-right">−{formatMoney(pnl.writtenOff)}</dd>
                </>
              )}
              <dt className="border-t border-border pt-1.5 font-semibold">Net position</dt>
              <dd className="border-t border-border pt-1.5 text-right font-semibold">{formatMoney(pnl.net)}</dd>
            </dl>
            <p className="mt-3 text-xs text-muted-foreground">
              Tax collected {formatMoney(pnl.taxCollected)} is a liability, not revenue.
            </p>
          </Card>
          <Card>
            <CardHeader title="Receivables aging" description="Unpaid balances in LKR, by days past due (FIN-01)" />
            <dl className="grid grid-cols-[1fr_auto] gap-y-1.5 text-sm tabular-nums">
              {buckets.map(([label, v]) => (
                <div key={label} className="contents">
                  <dt>{label}</dt>
                  <dd className="text-right">{formatMoney(v)}</dd>
                </div>
              ))}
            </dl>
            <h3 className="mt-5 mb-3 text-sm font-semibold">Customer balances</h3>
            {aging.customers.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nobody owes anything right now.</p>
            ) : (
              <ul className="flex flex-col gap-2 text-sm">
                {aging.customers.slice(0, 8).map((c) => (
                  <li key={c.id} className="flex justify-between gap-3">
                    <Link href={`/finance/invoices?company=${c.id}`} className="hover:underline">
                      {c.name}
                      <span className="block text-xs text-muted-foreground">
                        {c.invoices} open{Number(c.credit) > 0 ? ` · credit ${formatMoney(c.credit)}` : ""}
                      </span>
                    </Link>
                    <span className="text-right tabular-nums">
                      {formatMoney(c.outstanding)}
                      {Number(c.overdue) > 0 && (
                        <span className="block">
                          <StatusBadge tone="danger">{formatMoney(c.overdue)} late</StatusBadge>
                        </span>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        <Card>
          <CardHeader title="Due in the next 7 days or overdue" />
          {dueSoon.length === 0 ? (
            <p className="text-sm text-muted-foreground">No invoices due this week.</p>
          ) : (
            <TableWrap label="Invoices due soon">
              <thead>
                <tr>
                  <th className={th}>Invoice</th>
                  <th className={th}>Balance</th>
                  <th className={th}>Due</th>
                </tr>
              </thead>
              <tbody>
                {dueSoon.map((i) => (
                  <tr key={i.id}>
                    <td className={td}>
                      <Link href={`/finance/invoices/${i.id}`} className="font-medium hover:underline">
                        {i.number}
                      </Link>
                      <span className="block text-xs text-muted-foreground">{i.company.name}</span>
                    </td>
                    <td className={`${td} tabular-nums`}>
                      {formatMoney(i.total.minus(i.amountPaid).minus(i.creditApplied), i.currency)}
                    </td>
                    <td className={td}>
                      <StatusBadge tone={i.status === "overdue" ? "danger" : "warning"}>
                        {formatDate(i.dueDate, "UTC")}
                      </StatusBadge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </TableWrap>
          )}
        </Card>
        {commitments}
      </div>
    </>
  );
}
