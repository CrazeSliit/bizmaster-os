import type { Metadata } from "next";
import Link from "next/link";
import { forbidden } from "next/navigation";
import { getRoute } from "@/config/modules";
import { requirePage } from "@/server/auth/next";
import { ForbiddenError } from "@/server/errors";
import {
  DOMAINS,
  dashboard,
  dashboardFilters,
  periodOptions,
  visibleDomains,
  type Domain,
} from "@/server/services/dashboards";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState } from "@/components/shared/empty-state";
import { KpiTile } from "@/components/shared/kpi-tile";
import { LinkTabs } from "@/components/shared/link-tabs";
import { PipelineChart } from "@/components/shared/pipeline-chart";
import { Card, CardHeader } from "@/components/ui/card";
import { Field, Select } from "@/components/ui/form";
import { Button } from "@/components/ui/button";
import { Callout, StatusBadge } from "@/components/ui/status";
import type { ModuleAccent } from "@/config/modules";
import { formatDate } from "@/lib/dates";
import { formatMoney, formatMoneyCompact } from "@/lib/money";

export const metadata: Metadata = { title: getRoute("dashboards.home").route.label };

const ACCENT: Record<Domain, ModuleAccent> = {
  sales: "crm",
  finance: "finance",
  operations: "operations",
  customers: "crm",
  hr: "hr",
  renewals: "renewals",
};

function show(value: string | null, unit: string) {
  if (value === null) return "—";
  if (unit === "lkr") return formatMoneyCompact(value);
  if (unit === "pct") return `${value}%`;
  if (unit === "days") return `${value} d`;
  return Number(value).toLocaleString("en-US");
}

export default async function DashboardsPage({
  searchParams,
}: {
  searchParams: Promise<{ d?: string; period?: string; owner?: string; unit?: string }>;
}) {
  const actor = await requirePage("app", "dashboards.home");
  const sp = await searchParams;
  const now = new Date();
  const domains = visibleDomains(actor);
  const { route } = getRoute("dashboards.home");
  if (domains.length === 0) {
    return (
      <>
        <PageHeader eyebrow="Insight · Ch.10" title={route.label} description={route.purpose} icon="bar-chart" />
        <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:px-10">
          <EmptyState
            icon="bar-chart"
            title="No dashboard is open to your role."
            nextAction="Your own numbers are on My Day."
          />
        </div>
      </>
    );
  }
  const domain = (sp.d && sp.d in DOMAINS ? sp.d : domains[0]) as Domain;
  let data;
  try {
    data = await dashboard(
      actor,
      domain,
      sp.period,
      { ownerId: sp.owner || undefined, businessUnitId: sp.unit || undefined },
      now,
    );
  } catch (e) {
    // DSH-S1: a dashboard outside the role's areas is a 403 (and audited by the service).
    if (e instanceof ForbiddenError) forbidden();
    throw e;
  }
  const filters = domain === "sales" ? await dashboardFilters(actor) : null;
  const periods = periodOptions(now);
  const qs = (extra: Record<string, string | undefined>) => {
    const params = new URLSearchParams();
    const merged = { d: domain, period: data.period.key, owner: sp.owner, unit: sp.unit, ...extra };
    for (const [k, v] of Object.entries(merged)) if (v) params.set(k, v);
    return `/dashboards?${params.toString()}`;
  };
  const w = data.widgets as Record<string, unknown>;

  return (
    <>
      <PageHeader
        eyebrow="Insight · Ch.10"
        title={`${data.label} dashboard`}
        description={route.purpose}
        icon="bar-chart"
        accent={ACCENT[domain]}
      />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        <LinkTabs
          label="Dashboards"
          current={domain}
          items={domains.map((d) => ({
            key: d,
            label: DOMAINS[d].label,
            href: `/dashboards?d=${d}&period=${data.period.key}`,
          }))}
        />
        <div className="flex flex-wrap items-end gap-4">
          <LinkTabs
            label="Period"
            current={data.period.key}
            items={periods.map((p) => ({ key: p.key, label: p.label, href: qs({ period: p.key }) }))}
          />
          {filters && (
            <form method="get" className="flex flex-wrap items-end gap-2" aria-label="Filter the sales dashboard">
              <input type="hidden" name="d" value="sales" />
              <input type="hidden" name="period" value={data.period.key} />
              <Field label="Owner" htmlFor="f-owner">
                <Select id="f-owner" name="owner" defaultValue={sp.owner ?? ""}>
                  <option value="">Everyone</option>
                  {filters.owners.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Business unit" htmlFor="f-unit">
                <Select id="f-unit" name="unit" defaultValue={sp.unit ?? ""}>
                  <option value="">All</option>
                  {filters.units.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Button type="submit" variant="outline">
                Filter
              </Button>
            </form>
          )}
        </div>
        {data.limitedFinance && (
          <Callout tone="info">Your Finance access is limited to recurring costs and renewals (DSH-S2).</Callout>
        )}

        {data.tiles.length > 0 && (
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {data.tiles.map((t) => (
              <KpiTile
                key={t.key}
                label={t.label}
                value={show(t.value, t.unit)}
                hint={
                  t.target
                    ? `Target ${t.target.direction === "up" ? "≥" : "≤"} ${t.target.value}${t.unit === "pct" ? "%" : ""}${t.ok === false ? " — off target" : ""}`
                    : undefined
                }
                href={t.drill ? `/dashboards/drill?kpi=${t.key}&period=${data.period.key}` : undefined}
                accent={ACCENT[domain]}
                alert={t.ok === false}
              />
            ))}
          </div>
        )}

        {domain === "sales" && (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-5">
            <Card className="lg:col-span-3">
              <CardHeader title="Pipeline by stage" description="Open now; Won and Lost closed this month" />
              <PipelineChart
                bars={w.pipeline as never}
                caption="Projects per stage — hover or focus a bar for its LKR value."
              />
            </Card>
            <Card className="lg:col-span-2">
              <CardHeader title={`Leads by source — ${data.period.label}`} />
              <ul className="flex flex-col gap-1 text-sm">
                {(w.leadsBySource as { label: string; count: number }[]).map((s) => (
                  <li key={s.label} className="flex justify-between">
                    <span>{s.label}</span>
                    <span className="tabular-nums">{s.count}</span>
                  </li>
                ))}
                {(w.leadsBySource as unknown[]).length === 0 && (
                  <li className="text-muted-foreground">No leads in this period.</li>
                )}
              </ul>
            </Card>
          </div>
        )}

        {domain === "finance" && (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            {"aging" in w && (
              <Card>
                <CardHeader title="Receivables aging" />
                <dl className="grid grid-cols-[1fr_auto] gap-y-1 text-sm tabular-nums">
                  {Object.entries({
                    "Not yet due": "notDue",
                    "1–30 days late": "d0_30",
                    "31–60": "d31_60",
                    "61–90": "d61_90",
                    "90+": "d90",
                  }).map(([label, k]) => (
                    <div key={k} className="contents">
                      <dt>{label}</dt>
                      <dd className="text-right">{formatMoney((w.aging as Record<string, string>)[k])}</dd>
                    </div>
                  ))}
                </dl>
              </Card>
            )}
            {"upcoming" in w && (
              <MoneyList
                title="Upcoming payments"
                rows={w.upcoming as MoneyRow[]}
                href={(id) => `/finance/expenses?focus=${id}`}
              />
            )}
            <MoneyList
              title="Recurring commitments"
              rows={w.recurring as MoneyRow[]}
              href={() => "/finance/recurring"}
            />
            <MoneyList
              title="Renewals in the next 60 days"
              rows={w.renewals as MoneyRow[]}
              href={(id) => `/renewals/${id}`}
            />
          </div>
        )}

        {domain === "operations" && (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader title="Delivery by stage" />
              <ul className="flex flex-col gap-1 text-sm">
                {(w.byStage as { stage: string; count: number }[]).map((s) => (
                  <li key={s.stage} className="flex justify-between">
                    <span className="capitalize">{s.stage.replace("_", "-")}</span>
                    <span className="tabular-nums">{s.count}</span>
                  </li>
                ))}
              </ul>
            </Card>
            <Card>
              <CardHeader title={`Milestones due — ${data.period.label}`} />
              {(() => {
                const m = w.milestones as { total: number; done: number; late: number };
                return (
                  <p className="text-sm">
                    {m.total} due · {m.done} done ·{" "}
                    <StatusBadge tone={m.late ? "danger" : "success"}>{m.late} late</StatusBadge>
                  </p>
                );
              })()}
            </Card>
          </div>
        )}

        {domain === "customers" && (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader title="Clients by status" description={`${w.breached as number} open ticket(s) past SLA`} />
              <ul className="flex flex-col gap-1 text-sm">
                {(w.byStatus as { status: string; count: number }[]).map((s) => (
                  <li key={s.status} className="flex justify-between">
                    <span className="capitalize">{s.status.replace("_", " ")}</span>
                    <span className="tabular-nums">{s.count}</span>
                  </li>
                ))}
              </ul>
            </Card>
            <Card>
              <CardHeader title={`Health checks — ${data.period.label}`} />
              <ul className="flex flex-col gap-1 text-sm">
                {(w.health as { id: string; label: string; score: string; atRisk: boolean }[]).map((h) => (
                  <li key={h.id + h.score} className="flex justify-between">
                    <Link href={`/ops/clients/${h.id}`} className="hover:underline">
                      {h.label}
                    </Link>
                    <StatusBadge tone={h.atRisk ? "danger" : "success"}>{h.score}/5</StatusBadge>
                  </li>
                ))}
                {(w.health as unknown[]).length === 0 && <li className="text-muted-foreground">None this period.</li>}
              </ul>
            </Card>
          </div>
        )}

        {domain === "hr" && (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
            <Card>
              <CardHeader title={`Leave — ${data.period.label}`} />
              <ul className="flex flex-col gap-1 text-sm">
                {(w.leave as { type: string; days: number }[]).map((l) => (
                  <li key={l.type} className="flex justify-between">
                    <span>{l.type}</span>
                    <span className="tabular-nums">{l.days} d</span>
                  </li>
                ))}
                {(w.leave as unknown[]).length === 0 && <li className="text-muted-foreground">No approved leave.</li>}
              </ul>
            </Card>
            <Card>
              <CardHeader title="Payroll this month" />
              <p className="text-sm">
                {w.payroll
                  ? `${(w.payroll as { period: string; status: string }).period}: ${(w.payroll as { status: string }).status}`
                  : "Not calculated yet."}
              </p>
            </Card>
            <Card>
              <CardHeader title="Training and reviews" />
              <p className="text-sm">
                {(w.trainings as { count: number; cost: string }).count} training(s),{" "}
                {formatMoney((w.trainings as { cost: string }).cost)} · {w.reviews as number} review(s)
              </p>
            </Card>
          </div>
        )}

        {domain === "renewals" && (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader title="Coming up" />
              <ul className="flex flex-col gap-1 text-sm">
                {(w.windows as { label: string; count: number }[]).map((x) => (
                  <li key={x.label} className="flex justify-between">
                    <span>{x.label}</span>
                    <span className="tabular-nums">{x.count}</span>
                  </li>
                ))}
              </ul>
            </Card>
            <Card>
              <CardHeader title="Renewal value by month" description="Live renewals, in LKR" />
              <ul className="flex flex-col gap-1 text-sm">
                {(w.byMonth as { label: string; amount: string }[]).map((x) => (
                  <li key={x.label} className="flex justify-between">
                    <span>{x.label}</span>
                    <span className="tabular-nums">{formatMoney(x.amount)}</span>
                  </li>
                ))}
              </ul>
            </Card>
          </div>
        )}
      </div>
    </>
  );
}

type MoneyRow = { id: string; label: string; amount: string; due: string };

function MoneyList({ title, rows, href }: { title: string; rows: MoneyRow[]; href: (id: string) => string }) {
  return (
    <Card>
      <CardHeader title={title} />
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">None.</p>
      ) : (
        <ul className="flex flex-col gap-2 text-sm">
          {rows.map((r) => (
            <li key={r.id} className="flex justify-between gap-3">
              <Link href={href(r.id)} className="hover:underline">
                {r.label}
                <span className="block text-xs text-muted-foreground">
                  due {formatDate(new Date(`${r.due}T12:00:00+05:30`))}
                </span>
              </Link>
              <span className="tabular-nums">{formatMoney(r.amount)}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
