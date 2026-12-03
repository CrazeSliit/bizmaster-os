import { ExportButtons } from "@/components/command/export-buttons";
import { FilterBar, type CommandParams } from "@/components/command/filter-bar";
import {
  LedgerForms,
  OrderForm,
  OrderStatusForm,
  PartnerForm,
  PayoutForms,
  PreparePayoutForm,
  TermForm,
} from "@/components/command/partner-forms";
import { ReportTableView } from "@/components/command/report-table";
import { Disclosure } from "@/components/shared/disclosure";
import { KpiTile } from "@/components/shared/kpi-tile";
import { Card, CardHeader } from "@/components/ui/card";
import { StatusBadge } from "@/components/ui/status";
import type { UserActor } from "@/server/policies/actor";
import { partners, partnersTables } from "@/server/services/command-centre/partners";
import type { CommandFilters } from "@/server/services/command-centre/filters";
import { rangeOptions, rupees } from "@/lib/command";
import { formatMoneyCompact } from "@/lib/money";
import { TIME_ZONE } from "@/config/brand";
import { toDateKey } from "@/lib/workdays";

export async function PartnersTab({
  actor,
  params,
  filters,
  startMonth,
  now,
}: {
  actor: UserActor;
  params: CommandParams;
  filters: CommandFilters;
  startMonth: number;
  now: Date;
}) {
  const x = await partners(actor, filters, now);
  const [table, delivery, ...statements] = partnersTables(x);
  const today = toDateKey(now, TIME_ZONE);
  const empty = "No partners yet. An Owner adds the first one below.";
  return (
    <>
      <FilterBar params={params} periods={rangeOptions(now, startMonth)} />
      <Card>
        <CardHeader
          title={table.title}
          description={table.note}
          action={
            <ExportButtons params={{ tab: params.tab, period: params.period, from: params.from, to: params.to }} />
          }
        />
        <ReportTableView table={table} empty={empty} />
      </Card>
      <Card>
        <CardHeader title={delivery.title} />
        <ReportTableView table={delivery} empty={empty} />
      </Card>
      {x.can.orders && x.partners.some((p) => p.active) && (
        <Disclosure title="Give a sold line to a partner">
          {x.openLines.length ? (
            <OrderForm
              partners={x.partners.filter((p) => p.active).map((p) => ({ id: p.id, name: p.name }))}
              lines={x.openLines}
            />
          ) : (
            <p className="text-sm text-muted-foreground">
              Every sold line has a partner, or nothing has been sold yet.
            </p>
          )}
        </Disclosure>
      )}
      {x.partners.map((p) => (
        <Card key={p.id} className="flex flex-col gap-4">
          <CardHeader
            title={p.name}
            description={p.services}
            action={
              <span className="flex flex-wrap gap-2">
                <StatusBadge tone={p.apiStatus === "live" ? "success" : "neutral"}>{p.api}</StatusBadge>
                {!p.active && <StatusBadge tone="neutral">Closed</StatusBadge>}
                {p.late && <StatusBadge tone="warning">Slower than SLA</StatusBadge>}
              </span>
            }
          />
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <KpiTile
              label="Payable"
              value={formatMoneyCompact(p.payable)}
              hint={`Earned ${formatMoneyCompact(p.earned)} · paid ${formatMoneyCompact(p.paid)}`}
              accent="finance"
            />
            <KpiTile
              label="Orders"
              value={p.counts.orders}
              hint={`${p.counts.to_deliver} to deliver · ${p.counts.in_progress} in progress · ${p.counts.active} active`}
              accent="operations"
            />
            <KpiTile
              label="Average delivery"
              value={p.average === null ? "—" : `${p.average} days`}
              hint={p.slaDays ? `SLA ${p.slaDays} days` : "No SLA set"}
              accent="operations"
              alert={p.late}
            />
            <KpiTile
              label="Held"
              value={formatMoneyCompact(p.held)}
              hint="Disputed lines"
              accent="finance"
              alert={!p.held.isZero()}
            />
          </div>
          {p.openPayout ? (
            <div className="flex flex-col gap-3 rounded-xl border border-border p-4">
              <p className="text-sm">
                <span className="font-medium tabular-nums">LKR {rupees(p.openPayout.amount)}</span>{" "}
                <span className="text-muted-foreground">payout · {p.openPayout.statusLabel}</span>
              </p>
              {x.can.money && <PayoutForms payout={p.openPayout} today={today} />}
            </div>
          ) : (
            x.can.money && p.payable.gt(0) && <PreparePayoutForm partnerId={p.id} />
          )}
          <Disclosure title={`Terms (${p.terms.length})`} icon="chevron">
            <div className="flex flex-col gap-4">
              {p.terms.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  No terms yet. Orders can&apos;t be given until an Owner adds them.
                </p>
              ) : (
                <ul className="flex flex-col gap-1 text-sm">
                  {p.terms.map((t) => (
                    <li key={t.id}>
                      <span className="font-medium">{t.service}</span>: {t.text}{" "}
                      <span className="text-muted-foreground">from {t.from}</span>
                    </li>
                  ))}
                </ul>
              )}
              {x.can.terms && <TermForm partnerId={p.id} services={x.services} today={today} />}
            </div>
          </Disclosure>
          {p.orders.length > 0 && (
            <Disclosure title={`Orders (${p.orders.length})`} icon="chevron">
              <ul className="flex flex-col gap-3 text-sm">
                {p.orders.map((o) => (
                  <li key={o.id} className="flex flex-wrap items-end justify-between gap-3 border-b border-border pb-3">
                    <span>
                      <span className="font-medium">{o.label}</span>
                      <span className="block text-muted-foreground">
                        {o.work} · {o.terms} · {o.statusLabel}
                        {o.due ? ` · due ${o.due}` : ""}
                      </span>
                    </span>
                    {x.can.orders && <OrderStatusForm order={o} />}
                  </li>
                ))}
              </ul>
            </Disclosure>
          )}
          {p.payouts.length > 0 && (
            <Disclosure title="Payouts" icon="chevron">
              <ul className="flex flex-col gap-1 text-sm">
                {p.payouts.map((o) => (
                  <li key={o.id}>
                    {o.on} · <span className="tabular-nums">LKR {rupees(o.amount)}</span> · {o.statusLabel}
                    {o.paidOn ? ` ${o.paidOn}` : ""} <span className="text-muted-foreground">{o.note}</span>
                  </li>
                ))}
              </ul>
            </Disclosure>
          )}
          {x.can.money && (
            <Disclosure title="Adjust or hold" icon="chevron">
              <LedgerForms
                partnerId={p.id}
                lines={p.ledger
                  .filter((l) => l.free)
                  .map((l) => ({ id: l.id, held: l.held, label: `${l.on} ${l.reason} ${rupees(l.amount)}` }))}
              />
            </Disclosure>
          )}
          {x.can.terms && (
            <Disclosure title="Edit partner" icon="chevron">
              <PartnerForm key={p.version} partner={p} />
            </Disclosure>
          )}
        </Card>
      ))}
      {statements.map((t) => (
        <Card key={t.key}>
          <CardHeader title={t.title} description={t.note} />
          <ReportTableView table={t} empty="" />
        </Card>
      ))}
      {x.can.terms && (
        <Disclosure title="Add a partner">
          <PartnerForm />
        </Disclosure>
      )}
    </>
  );
}
