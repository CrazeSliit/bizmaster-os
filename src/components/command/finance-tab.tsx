import { ExportButtons } from "@/components/command/export-buttons";
import type { CommandParams } from "@/components/command/filter-bar";
import { AddPayForm, ApprovePayForm, MarkPaidForm, RejectPayForm } from "@/components/command/pay-forms";
import { ReportTableView } from "@/components/command/report-table";
import { Disclosure } from "@/components/shared/disclosure";
import { KpiTile } from "@/components/shared/kpi-tile";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Field, Input } from "@/components/ui/form";
import type { UserActor } from "@/server/policies/actor";
import { pay, payTables } from "@/server/services/command-centre/pay";
import type { CommandFilters } from "@/server/services/command-centre/filters";
import { PAY_STATUS_LABELS, PAY_TYPE_LABELS } from "@/server/services/finance/staff-payments";
import { rupees } from "@/lib/command";
import { formatMoneyCompact } from "@/lib/money";
import { TIME_ZONE } from "@/config/brand";
import { toDateKey } from "@/lib/workdays";

export async function FinanceTab({ actor, params, filters, now }: { actor: UserActor; params: CommandParams; filters: CommandFilters; now: Date }) {
  const p = await pay(actor, filters, now);
  const tables = payTables(p);
  const teams = tables.slice(0, p.teams.length);
  const [commission, entries] = tables.slice(p.teams.length);
  const today = toDateKey(now, TIME_ZONE);
  const open = p.entries.filter((e) => e.canDecide || e.canWithdraw || e.canPay);
  return (
    <>
      <Card>
        <form action="/command" method="get" aria-label="Month" className="flex flex-wrap items-end gap-3">
          <input type="hidden" name="tab" value="finance" />
          <Field label="Month" htmlFor="f-month">
            <Input id="f-month" name="period" type="month" defaultValue={p.month} max={today.slice(0, 7)} />
          </Field>
          <Button type="submit">Show</Button>
        </form>
      </Card>
      <p className="text-sm text-muted-foreground">Opening this tab is recorded in the audit log. Salary and promotion come from payroll and approved salary changes; the rest are entries approved by Finance and, when needed, the CEO.</p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <KpiTile label={`Total payable, ${p.label}`} value={formatMoneyCompact(p.payable)} hint="Sales, operation and partner teams" accent="finance" />
        <KpiTile label="Waiting for approval" value={p.waiting} accent="finance" alert={p.waiting > 0} />
        <KpiTile label="Approved, not paid" value={p.unpaid} accent="finance" />
        <KpiTile label="CEO approval above" value={p.settings.approvalLimit ? formatMoneyCompact(p.settings.approvalLimit) : "Every entry"} hint="Bonuses always need the CEO" href={actor.isOwner ? "/settings" : undefined} accent="finance" />
      </div>
      {teams.map((t, i) => (
        <Card key={t.key}>
          <CardHeader title={t.title} description={t.note} action={i === 0 ? <ExportButtons params={{ tab: params.tab, period: p.month }} /> : undefined} />
          <ReportTableView table={t} empty="Nobody in this team in this month." />
        </Card>
      ))}
      <Card>
        <CardHeader title={commission.title} description={commission.note} />
        <ReportTableView table={commission} empty="No sale was fully paid in this month." />
        {p.unmatchedSales > 0 && (
          <p className="mt-3 text-sm text-muted-foreground">
            {p.unmatchedSales} sale{p.unmatchedSales === 1 ? "" : "s"} belong{p.unmatchedSales === 1 ? "s" : ""} to someone without an employee record. Link their user in People to see them here.
          </p>
        )}
      </Card>
      <Disclosure title="Add a pay entry">
        <AddPayForm month={p.month} employees={p.employees} partners={p.partners} corrections={p.entries.filter((e) => e.status === "approved" || e.status === "paid").map((e) => ({ id: e.id, label: `${e.name}: ${PAY_TYPE_LABELS[e.type]} ${rupees(e.amount)}` }))} />
      </Disclosure>
      {open.length > 0 && (
        <Card>
          <CardHeader title="For you to do" description="Approving and recording a payment ask for your authenticator code." />
          <ul className="flex flex-col gap-4">
            {open.map((e) => {
              const entry = { id: e.id, version: e.version, label: `${PAY_TYPE_LABELS[e.type]} of ${e.name}` };
              return (
                <li key={e.id} className="flex flex-col gap-3 rounded-xl border border-border p-4">
                  <p className="text-sm">
                    <span className="font-medium">{e.name}</span> · {PAY_TYPE_LABELS[e.type]}
                    {e.correctsId ? " (correction)" : ""} · <span className="font-medium tabular-nums">LKR {rupees(e.amount)}</span>
                    <span className="block text-xs text-muted-foreground">
                      {e.reason} · made by {e.madeBy} · {PAY_STATUS_LABELS[e.status]}
                    </span>
                  </p>
                  <div className="flex flex-wrap items-end gap-4">
                    {e.canDecide && <ApprovePayForm entry={entry} />}
                    {(e.canDecide || e.canWithdraw) && <RejectPayForm entry={entry} withdraw={!e.canDecide} />}
                    {e.canPay && <MarkPaidForm entry={entry} today={today} />}
                  </div>
                </li>
              );
            })}
          </ul>
        </Card>
      )}
      <Card>
        <CardHeader title={entries.title} description={entries.note} />
        <ReportTableView table={entries} empty="No entries for this month. Add a commission, incentive or bonus." />
      </Card>
    </>
  );
}
