import type { Metadata } from "next";
import Link from "next/link";
import { getRoute } from "@/config/modules";
import { requirePage } from "@/server/auth/next";
import { getMonthClose } from "@/server/services/finance/month-close";
import { PageHeader } from "@/components/shared/page-header";
import { LinkTabs } from "@/components/shared/link-tabs";
import { Card, CardHeader } from "@/components/ui/card";
import { Callout, StatusBadge } from "@/components/ui/status";
import { formatDateTime } from "@/lib/dates";
import { periodContaining, periodFromKey, shiftPeriod } from "@/lib/periods";
import { ExportForm, MonthCloseStep } from "../forms";

export const metadata: Metadata = { title: getRoute("finance.close").route.label };

export default async function MonthClosePage({ searchParams }: { searchParams: Promise<{ period?: string }> }) {
  const actor = await requirePage("app", "finance.close");
  const sp = await searchParams;
  const now = new Date();
  const last = shiftPeriod(periodContaining("month", now), -1);
  const months = [0, 1, 2, 3, 4, 5].map((i) => shiftPeriod(last, -i));
  let period = last;
  try {
    if (sp.period) period = periodFromKey(sp.period);
    if (period.kind !== "month") period = last;
  } catch {
    period = last;
  }
  const { row, checks, ended, history } = await getMonthClose(actor, period.key, now);
  const { route } = getRoute("finance.close");
  const closed = row?.status === "closed";
  const allOk = checks.every((c) => c.ok);
  const canClose = actor.isOwner || actor.roleKeys.includes("finance");

  return (
    <>
      <PageHeader
        eyebrow="Finance · Ch.05"
        title={route.label}
        description={route.purpose}
        icon="calendar-check"
        accent="finance"
      />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        <LinkTabs
          label="Month"
          current={period.key}
          items={[periodContaining("month", now), ...months].map((m) => {
            const h = history.find((x) => x.period === m.key);
            return {
              key: m.key,
              label: `${m.label}${h?.status === "closed" ? " ✓" : ""}`,
              href: `/finance/month-close?period=${m.key}`,
            };
          })}
        />
        {closed && (
          <Callout tone="success" title={`${period.label} is closed and locked`}>
            Closed {row?.closedAt ? formatDateTime(row.closedAt) : ""}. Records dated in this month can&apos;t change
            until an Owner reopens it (FIN-S11).
          </Callout>
        )}
        {row?.status === "reopened" && (
          <Callout tone="warning" title="Reopened">
            {row.reopenReason} — {row.reopenedAt ? formatDateTime(row.reopenedAt) : ""}. Confirm the review again, then
            close.
          </Callout>
        )}
        {!ended && (
          <Callout tone="info">
            {period.label} hasn&apos;t ended yet — you can work through the checklist, and close it once the month is
            over.
          </Callout>
        )}

        <Card>
          <CardHeader
            title={`Checklist — ${period.label}`}
            description="The system checks the first three; the Owner confirms the fourth (FIN-11)"
          />
          <ol className="flex flex-col gap-4">
            {checks.map((c, i) => (
              <li key={c.key} className="flex flex-col gap-2 border-l-2 border-border pl-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-medium">
                    {i + 1}. {c.label}
                  </p>
                  <StatusBadge tone={c.ok ? "success" : "danger"}>{c.ok ? "Done" : "Not yet"}</StatusBadge>
                </div>
                <p className="text-sm text-muted-foreground">{c.detail}</p>
                {c.blockers.length > 0 && (
                  <ul className="flex flex-col gap-1 text-sm">
                    {c.blockers.slice(0, 15).map((b, n) => (
                      <li key={n}>
                        <Link href={b.href} className="underline underline-offset-4">
                          {b.label}
                        </Link>
                      </li>
                    ))}
                    {c.blockers.length > 15 && (
                      <li className="text-muted-foreground">…and {c.blockers.length - 15} more</li>
                    )}
                  </ul>
                )}
                {c.key === "reviewed" && !c.ok && actor.isOwner && (
                  <div className="flex flex-wrap gap-3 text-sm">
                    <Link href={`/finance?period=${period.key}`} className="underline underline-offset-4">
                      Review the P&L
                    </Link>
                    <Link href="/finance/cash-flow" className="underline underline-offset-4">
                      Review the cash flow
                    </Link>
                    <MonthCloseStep period={period.key} step="review" label="I reviewed the P&L and cash flow" />
                  </div>
                )}
              </li>
            ))}
          </ol>
          {!closed && canClose && (
            <div className="mt-6">
              {allOk && ended ? (
                <MonthCloseStep
                  period={period.key}
                  step="close"
                  label={`Close and lock ${period.label}`}
                  variant="primary"
                />
              ) : (
                <p className="text-sm text-muted-foreground">
                  Close becomes available once every item is done and the month has ended (FIN-S10).
                </p>
              )}
            </div>
          )}
          {closed && actor.isOwner && (
            <div className="mt-6 max-w-xl">
              <MonthCloseStep period={period.key} step="reopen" label="Reopen the month" needsReason />
            </div>
          )}
        </Card>

        <Card>
          <CardHeader
            title="Export for the accountant"
            description="Invoices, payments, expenses and payroll journals in the documented CSV format (FIN-14). Needs a 2FA confirmation; a month that isn't closed is marked provisional."
          />
          <ExportForm
            months={[periodContaining("month", now), ...months].map((m) => ({ key: m.key, label: m.label }))}
          />
        </Card>
      </div>
    </>
  );
}
