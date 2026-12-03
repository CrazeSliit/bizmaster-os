import type { StackSeries } from "@/components/command/charts";
import { ExportButtons } from "@/components/command/export-buttons";
import { FilterBar, commandHref, type CommandParams } from "@/components/command/filter-bar";
import { CumulativeArea, MonthlyBars, ProductStack, ProspectDonut } from "@/components/command/lazy-charts";
import { ReassignForm } from "@/components/command/reassign-form";
import { ReportTableView } from "@/components/command/report-table";
import { Disclosure } from "@/components/shared/disclosure";
import { KpiTile } from "@/components/shared/kpi-tile";
import { LinkTabs } from "@/components/shared/link-tabs";
import { Card, CardHeader } from "@/components/ui/card";
import type { UserActor } from "@/server/policies/actor";
import { clients, clientsTables } from "@/server/services/command-centre/clients";
import { expenses, expensesTables } from "@/server/services/command-centre/expenses";
import { operation, operationTables } from "@/server/services/command-centre/operation";
import { people, peopleTables } from "@/server/services/command-centre/people";
import { performance, performanceTables } from "@/server/services/command-centre/performance";
import { pipeline, pipelineTables, type Pipeline } from "@/server/services/command-centre/pipeline";
import { renewals, renewalsTables } from "@/server/services/command-centre/renewals";
import { change, sales, salesTables } from "@/server/services/command-centre/sales";
import type { CommandFilters } from "@/server/services/command-centre/filters";
import { HR_TEAM_EMPTY, percent, rangeOptions, type PipelineStep } from "@/lib/command";
import { formatMoneyCompact } from "@/lib/money";

interface TabProps {
  actor: UserActor;
  params: CommandParams;
  filters: CommandFilters;
  startMonth: number;
  now: Date;
}

const exportParams = (p: CommandParams) => ({
  tab: p.tab,
  view: p.view,
  period: p.period,
  from: p.from,
  to: p.to,
  team: p.team,
  member: p.member,
  product: p.product,
  partner: p.partner,
  state: p.state,
});

const compact = (v: Parameters<typeof formatMoneyCompact>[0]) => formatMoneyCompact(v);

// ─── Pipeline ────────────────────────────────────────────────────────────────

/** The two columns of the owner's pipeline (E-78): the main path, and the follow-ups off it. */
const STEP_ROWS: [PipelineStep, PipelineStep | null][] = [
  ["lead", null],
  ["qualified_lead", "follow_up"],
  ["sale_confirmed", "payment_follow_up"],
  ["advance_paid", null],
  ["full_payment", null],
];
const STEP_GRID = "grid grid-cols-1 items-stretch gap-2 sm:grid-cols-[minmax(0,1fr)_2rem_minmax(0,1fr)]";

function PipelineStructure({ p, params }: { p: Pipeline; params: CommandParams }) {
  const tile = (key: PipelineStep) => {
    const s = p.steps.find((x) => x.step === key)!;
    const on = p.selectedStep === key;
    return (
      <KpiTile
        label={on ? `${s.label} (filter on)` : s.label}
        value={s.count}
        hint={`${compact(s.value)} · ${s.hint}`}
        href={commandHref(params, { state: on ? undefined : key })}
        accent="crm"
        alert={key === "payment_follow_up" && s.count > 0}
      />
    );
  };
  return (
    <ol aria-label="Pipeline steps" className="flex flex-col">
      {STEP_ROWS.map(([main, side], i) => (
        <li key={main} className="flex flex-col">
          {i > 0 && (
            <div aria-hidden className={STEP_GRID}>
              <div className="mx-auto h-5 w-px bg-border" />
            </div>
          )}
          <div className={STEP_GRID}>
            {tile(main)}
            {side && (
              <>
                <span aria-hidden className="hidden self-center text-center text-muted-foreground sm:block">
                  →
                </span>
                <div className="ml-6 sm:ml-0">{tile(side)}</div>
              </>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}

export async function PipelineTab({ actor, params, filters, startMonth, now }: TabProps) {
  const p = await pipeline(actor, filters, now);
  const tables = new Map(pipelineTables(p).map((t) => [t.key, t]));
  const stages = tables.get("stages")!;
  const list = tables.get("opportunities")!;
  const open = p.rows.filter((o) => !o.won);
  return (
    <>
      <FilterBar
        params={params}
        periods={rangeOptions(now, startMonth)}
        teams={p.options.teams}
        members={p.options.members}
      />
      <PipelineStructure p={p} params={params} />
      <p className="text-sm text-muted-foreground">
        Side exits in {p.range.label}: {p.exits.map((e) => `${e.label} ${e.count} (${compact(e.value)})`).join(", ")}.
        Nothing is dragged: a lead moves when its event is recorded.
      </p>
      <Card>
        <CardHeader
          title={list.title}
          description="Select a step above to filter the list."
          action={<ExportButtons params={exportParams(params)} />}
        />
        <ReportTableView
          table={list}
          hrefs={p.rows.map((o) => (o.won || p.canOpenAll ? `/crm/opportunities/${o.id}` : undefined))}
          empty="Nothing in this step. Add a lead, or choose another step."
        />
      </Card>
      {p.canOpenAll && open.length > 0 && (
        <Disclosure title="Reassign a lead" icon="chevron">
          <ReassignForm
            leads={open.map((o) => ({
              value: `${o.id}:${o.version}`,
              label: `${o.number} · ${o.company} (${o.owner})`,
            }))}
            people={p.options.members}
          />
        </Disclosure>
      )}
      <Card>
        <CardHeader title={stages.title} description={stages.note} />
        <ReportTableView table={stages} empty="" />
      </Card>
    </>
  );
}

// ─── Business / Sales ────────────────────────────────────────────────────────

export async function BusinessTab(props: TabProps) {
  const view = props.params.view === "sales" ? "sales" : "performance";
  return (
    <>
      <LinkTabs
        label="Business / Sales"
        current={view}
        items={[
          // The period and the team / member filters are shared by both views.
          {
            key: "performance",
            label: "Performance",
            href: commandHref(props.params, {
              view: undefined,
              product: undefined,
              partner: undefined,
              table: undefined,
            }),
          },
          { key: "sales", label: "Sales", href: commandHref(props.params, { view: "sales", by: undefined }) },
        ]}
      />
      {view === "sales" ? await SalesView(props) : await PerformanceView(props)}
    </>
  );
}

async function PerformanceView({ actor, params, filters, startMonth, now }: TabProps) {
  const p = await performance(actor, filters, now);
  const by = params.by === "member" ? "member" : "team";
  const [funnel, stages] = performanceTables(p, by);
  const top = Math.max(1, p.company.total);
  const empty = "No leads were created in this period. Add a lead, or choose another period.";
  return (
    <>
      <FilterBar
        params={params}
        periods={rangeOptions(now, startMonth)}
        teams={p.options.teams}
        members={p.options.members}
      />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title="Conversion funnel" description={p.range.label} />
          <ol className="flex flex-col gap-1">
            {p.funnel.map((s) => (
              <li key={s.step} className="grid grid-cols-[8.5rem_1fr] items-center gap-3 py-1 text-sm">
                <span className="text-muted-foreground">{s.label}</span>
                <span className="relative mr-24 h-5">
                  <span
                    aria-hidden="true"
                    className="absolute inset-y-0 left-0 rounded-r-[4px] bg-chart-pipeline"
                    style={{ width: s.count ? `${Math.max(2, (s.count / top) * 100)}%` : 0 }}
                  />
                  <span
                    className="absolute top-1/2 -translate-y-1/2 pl-2 whitespace-nowrap tabular-nums"
                    style={{ left: s.count ? `${Math.max(2, (s.count / top) * 100)}%` : 0 }}
                  >
                    <span className="font-medium">{s.count}</span>{" "}
                    <span className="text-xs text-muted-foreground">{percent(s.count, p.company.total)}</span>
                  </span>
                </span>
              </li>
            ))}
          </ol>
        </Card>
        <Card>
          <CardHeader title="Prospect mix" description="Where the prospects of this period came from" />
          {p.company.total === 0 ? (
            <p className="text-sm text-muted-foreground">{empty}</p>
          ) : (
            <ProspectDonut
              slices={p.mix.map((m) => ({ ...m, share: percent(m.count, p.company.total, 0) }))}
              total={p.company.total}
            />
          )}
        </Card>
      </div>
      <LinkTabs
        label="Show by"
        current={by}
        items={[
          { key: "team", label: "Team-wise", href: commandHref(params, { by: undefined }) },
          { key: "member", label: "Member-wise", href: commandHref(params, { by: "member" }) },
        ]}
      />
      <Card>
        <CardHeader
          title={funnel.title}
          description={funnel.note}
          action={<ExportButtons params={exportParams(params)} />}
        />
        <ReportTableView table={funnel} empty={empty} />
      </Card>
      <Card>
        <CardHeader title={stages.title} description={stages.note} />
        <ReportTableView table={stages} empty={empty} />
      </Card>
    </>
  );
}

const OTHER_SERIES: StackSeries = { id: "other", name: "Other products", slot: 8 };

async function SalesView({ actor, params, filters, startMonth, now }: TabProps) {
  const s = await sales(actor, filters, now);
  const cumulative = params.table === "cumulative";
  const [monthly, summary, productMonthly, productCumulative] = salesTables(s);
  const last = s.months.at(-1);
  const points = s.months.map((m) => ({ label: m.label, value: Number(m.value), cumulative: Number(m.cumulative) }));
  // Seven products keep a colour of their own, by their place in the catalogue; the rest share "Other products".
  const named = s.products.filter((p) => p.slot !== null);
  const rest = s.products.filter((p) => p.slot === null);
  const series: StackSeries[] = [
    ...named.map((p) => ({ id: p.id, name: p.name, slot: p.slot! })),
    ...(rest.length ? [OTHER_SERIES] : []),
  ];
  const stack = s.months.map((m) => ({
    label: m.label,
    ...Object.fromEntries(named.map((p) => [p.id, Number(m.products[p.id])])),
    ...(rest.length ? { [OTHER_SERIES.id]: rest.reduce((t, p) => t + Number(m.products[p.id]), 0) } : {}),
  }));
  const max = Math.max(1, ...s.products.map((p) => Number(p.value)));
  const empty = "No sale was fully paid in this period. Record the final payment of a deal, or choose another period.";
  return (
    <>
      <FilterBar
        params={params}
        periods={rangeOptions(now, startMonth)}
        teams={s.options.teams}
        members={s.options.members}
        products={s.options.products}
        partners={s.options.partners}
      />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <KpiTile
          label={last ? `Sales in ${last.label}` : "Sales"}
          value={formatMoneyCompact(last?.value ?? 0)}
          hint={last ? `${change(last.value, s.months.at(-2)?.value)} against the month before` : undefined}
          accent="crm"
        />
        <KpiTile
          label="Cumulative"
          value={formatMoneyCompact(last?.cumulative ?? 0)}
          hint={s.range.label}
          accent="crm"
        />
        <KpiTile
          label="Monthly average"
          value={formatMoneyCompact(s.monthlyAverage)}
          hint={`${s.months.length} month${s.months.length === 1 ? "" : "s"}`}
          accent="crm"
        />
        <KpiTile
          label="Deals closed"
          value={s.deals}
          hint={s.averageDeal ? `Average ${formatMoneyCompact(s.averageDeal)}` : "None fully paid yet"}
          accent="crm"
        />
      </div>
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title="Monthly sales value" description="LKR, deals fully paid in the month" />
          <MonthlyBars points={points} />
        </Card>
        <Card>
          <CardHeader title="Cumulative sales" description="Running total, LKR" />
          <CumulativeArea points={points} />
        </Card>
      </div>
      <Card>
        <CardHeader
          title={monthly.title}
          description={monthly.note}
          action={<ExportButtons params={exportParams(params)} />}
        />
        <ReportTableView table={monthly} empty={empty} />
      </Card>
      <Card>
        <CardHeader title={summary.title} description={s.range.label} />
        {s.products.length > 0 && (
          <ul className="mb-4 flex flex-col gap-1">
            {s.products.map((p) => (
              <li key={p.id} className="grid grid-cols-[9rem_1fr] items-center gap-3 py-1 text-sm">
                <span className="truncate text-muted-foreground">{p.name}</span>
                <span className="relative mr-20 h-5">
                  <span
                    aria-hidden="true"
                    className="absolute inset-y-0 left-0 rounded-r-[4px] bg-chart-pipeline"
                    style={{ width: `${Math.max(0, (Number(p.value) / max) * 100)}%` }}
                  />
                  <span
                    className="absolute top-1/2 -translate-y-1/2 pl-2 whitespace-nowrap tabular-nums"
                    style={{ left: `${Math.max(0, (Number(p.value) / max) * 100)}%` }}
                  >
                    {formatMoneyCompact(p.value).replace("LKR ", "")}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        )}
        <ReportTableView table={summary} empty={empty} />
      </Card>
      {s.products.length > 0 && (
        <Card>
          <CardHeader title="Monthly sales by product" description="LKR" />
          <ProductStack series={series} points={stack} />
        </Card>
      )}
      <LinkTabs
        label="Product table"
        current={cumulative ? "cumulative" : "monthly"}
        items={[
          { key: "monthly", label: "Monthly", href: commandHref(params, { table: undefined }) },
          { key: "cumulative", label: "Cumulative", href: commandHref(params, { table: "cumulative" }) },
        ]}
      />
      <Card>
        <CardHeader
          title={(cumulative ? productCumulative : productMonthly).title}
          description="The export contains both tables."
        />
        {s.products.length === 0 ? (
          <p className="text-sm text-muted-foreground">{empty}</p>
        ) : (
          <ReportTableView table={cumulative ? productCumulative : productMonthly} empty={empty} />
        )}
      </Card>
    </>
  );
}

// ─── Operation ───────────────────────────────────────────────────────────────

export async function OperationTab({ actor, params, filters, startMonth, now }: TabProps) {
  const o = await operation(actor, filters, now);
  const [table] = operationTables(o);
  return (
    <>
      <FilterBar params={params} periods={rangeOptions(now, startMonth)} />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {o.cards.map((c) => {
          const on = o.selected === c.state;
          return (
            <KpiTile
              key={c.state}
              label={on ? `${c.label} (filter on)` : c.label}
              value={c.count}
              hint={`${c.hint}${c.alerts ? ` · ${c.alerts} with an alert` : ""}`}
              href={commandHref(params, { state: on ? undefined : c.state })}
              accent="operations"
              alert={c.alerts > 0}
            />
          );
        })}
      </div>
      <Card>
        <CardHeader
          title={table.title}
          description={`Projects alive in ${o.range.label}. Select a card to filter the list.`}
          action={<ExportButtons params={exportParams(params)} />}
        />
        <ReportTableView
          table={table}
          hrefs={o.projects.map((p) => `/ops/projects/${p.id}`)}
          empty="No projects here. A project opens by itself when a deal is won."
        />
      </Card>
    </>
  );
}

// ─── Clients ─────────────────────────────────────────────────────────────────

export async function ClientsTab({ actor, params, now }: TabProps) {
  const c = await clients(actor, now);
  const [table] = clientsTables(c);
  return (
    <>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <KpiTile label="Clients" value={c.rows.length} accent="operations" />
        <KpiTile label="Balance owed" value={compact(c.total)} accent="finance" />
        <KpiTile label="With a late payment" value={c.late} accent="finance" alert={c.late > 0} />
        <KpiTile
          label="At risk"
          value={c.atRisk}
          href="/ops/clients?status=at_risk"
          accent="operations"
          alert={c.atRisk > 0}
        />
      </div>
      <Card>
        <CardHeader
          title={table.title}
          description={table.note}
          action={<ExportButtons params={exportParams(params)} />}
        />
        <ReportTableView
          table={table}
          hrefs={c.rows.map((r) => `/ops/clients/${r.id}`)}
          empty="No clients yet. A client is added by itself when a deal is won."
        />
      </Card>
    </>
  );
}

// ─── HR ──────────────────────────────────────────────────────────────────────

export async function HrTab({ actor, params, now }: TabProps) {
  const p = await people(actor, now);
  const tables = peopleTables(p);
  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          Figures are for today and this month. Opening this tab is recorded in the audit log.
        </p>
        <ExportButtons params={exportParams(params)} />
      </div>
      {tables.map((t, i) => (
        <Card key={t.key}>
          <CardHeader title={t.title} />
          <ReportTableView
            table={t}
            hrefs={p.teams[i].members.map((m) => `/hr/employees/${m.id}`)}
            empty={HR_TEAM_EMPTY[p.teams[i].key]}
          />
        </Card>
      ))}
    </>
  );
}

// ─── Renewals ────────────────────────────────────────────────────────────────

export async function RenewalsTab({ actor, params, filters, now }: TabProps) {
  const x = await renewals(actor, filters, now);
  const [table] = renewalsTables(x);
  return (
    <>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {x.windows.map((w) => {
          const on = x.selected === w.window;
          return (
            <KpiTile
              key={w.window}
              label={on ? `${w.label} (filter on)` : w.label}
              value={w.count}
              hint={`${w.hint} · ${compact(w.value)}`}
              href={commandHref(params, { state: on ? undefined : w.window })}
              accent="renewals"
              alert={w.window === "overdue" && w.count > 0}
            />
          );
        })}
      </div>
      <Card>
        <CardHeader
          title={table.title}
          description="Open a renewal to renew it, bill the client or cancel it."
          action={<ExportButtons params={exportParams(params)} />}
        />
        <ReportTableView
          table={table}
          hrefs={x.rows.map((i) => `/renewals/${i.id}`)}
          empty="No renewals here. Add a domain, hosting, licence or contract in Renewals."
        />
      </Card>
    </>
  );
}

// ─── Expenses ────────────────────────────────────────────────────────────────

export async function ExpensesTab({ actor, params, filters, startMonth, now }: TabProps) {
  const x = await expenses(actor, filters, now);
  const [list, recurring] = expensesTables(x);
  return (
    <>
      <FilterBar params={params} periods={rangeOptions(now, startMonth)} />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        {x.states.map((s) => {
          const on = x.selected === s.state;
          return (
            <KpiTile
              key={s.state}
              label={on ? `${s.label} (filter on)` : s.label}
              value={s.count}
              hint={compact(s.value)}
              href={commandHref(params, { state: on ? undefined : s.state })}
              accent="finance"
            />
          );
        })}
        <KpiTile
          label="Recurring per month"
          value={compact(x.monthlyRecurring)}
          hint={`${x.recurring.length} active`}
          href="/finance/recurring"
          accent="finance"
        />
      </div>
      <Card>
        <CardHeader
          title={list.title}
          description={list.note ?? "Open an entry to approve it or mark it paid."}
          action={<ExportButtons params={exportParams(params)} />}
        />
        <ReportTableView
          table={list}
          hrefs={x.rows.map((e) => `/finance/expenses?view=all&focus=${e.id}`)}
          empty="No expenses in this period. Add one in Finance, or choose another period."
        />
      </Card>
      <Card>
        <CardHeader title={recurring.title} description={recurring.note} />
        <ReportTableView
          table={recurring}
          hrefs={x.recurring.map(() => "/finance/recurring")}
          empty="No recurring expenses. Add one in Finance › Recurring."
        />
      </Card>
    </>
  );
}
