import type { Metadata } from "next";
import { getRoute } from "@/config/modules";
import { requirePage } from "@/server/auth/next";
import { expenseFormOptions, listRecurring } from "@/server/services/finance/expenses";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState } from "@/components/shared/empty-state";
import { Disclosure } from "@/components/shared/disclosure";
import { Card, TableWrap, td, th } from "@/components/ui/card";
import { StatusBadge } from "@/components/ui/status";
import { TIME_ZONE } from "@/config/brand";
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { dec } from "@/lib/money";
import { toDateKey } from "@/lib/workdays";
import { RecurringForm, ToggleRecurringForm } from "../forms";

export const metadata: Metadata = { title: getRoute("finance.recurring").route.label };

const PER_MONTH: Record<string, number> = { monthly: 1, quarterly: 3, annual: 12 };

export default async function RecurringPage() {
  const actor = await requirePage("app", "finance.recurring");
  const [rows, options] = await Promise.all([listRecurring(actor), expenseFormOptions(actor)]);
  const { route } = getRoute("finance.recurring");
  const today = toDateKey(new Date(), TIME_ZONE);
  const monthly = rows
    .filter((r) => r.active)
    .reduce((t, r) => t.plus(r.amount.times(r.fxRate).dividedBy(PER_MONTH[r.cycle] ?? 1)), dec(0));

  return (
    <>
      <PageHeader
        eyebrow="Finance · Ch.05"
        title={route.label}
        description={route.purpose}
        icon="repeat"
        accent="finance"
      />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        <Disclosure title="Add a recurring expense" icon="plus" defaultOpen={rows.length === 0}>
          <p className="mb-4 text-sm text-muted-foreground">
            Annual domains, hosting and licences live in Renewals (with their own reminders); this is for rent,
            internet, software and other monthly or quarterly costs.
          </p>
          <RecurringForm
            categories={options.categories}
            vendors={options.vendors.filter((v) => v.status === "approved")}
            users={options.users}
            me={actor.userId}
            today={today}
          />
        </Disclosure>
        {rows.length > 0 && (
          <p className="text-sm text-muted-foreground">Active commitments ≈ {formatMoney(monthly)} a month.</p>
        )}
        {rows.length === 0 ? (
          <EmptyState icon="repeat" title={route.emptyState.title} nextAction={route.emptyState.nextAction} />
        ) : (
          <Card>
            <TableWrap label="Recurring expenses">
              <thead>
                <tr>
                  <th className={th}>Commitment</th>
                  <th className={th}>Amount</th>
                  <th className={th}>Next due</th>
                  <th className={th}>Responsible</th>
                  <th className={th} />
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td className={td}>
                      <span className="font-medium">{r.name}</span>
                      <span className="block text-xs text-muted-foreground">
                        {r.vendor.name} · {r.cycle} · raised {r.leadDays} days ahead
                      </span>
                    </td>
                    <td className={`${td} whitespace-nowrap tabular-nums`}>{formatMoney(r.amount, r.currency)}</td>
                    <td className={`${td} whitespace-nowrap`}>
                      {r.active ? formatDate(r.nextDueDate, "UTC") : <StatusBadge tone="neutral">Paused</StatusBadge>}
                    </td>
                    <td className={td}>{r.owner.name}</td>
                    <td className={td}>
                      <ToggleRecurringForm id={r.id} active={r.active} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </TableWrap>
          </Card>
        )}
      </div>
    </>
  );
}
