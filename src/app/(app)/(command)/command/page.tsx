import type { Metadata } from "next";
import Link from "next/link";
import { forbidden } from "next/navigation";
import { getRoute } from "@/config/modules";
import { requirePage } from "@/server/auth/next";
import { prisma } from "@/server/db";
import { ForbiddenError, ValidationError } from "@/server/errors";
import type { UserActor } from "@/server/policies/actor";
import { visibleTabs } from "@/server/policies/command";
import { ceoDashboard, myDay } from "@/server/services/command";
import { getSetting } from "@/server/services/settings";
import type { CommandParams } from "@/components/command/filter-bar";
import { FinanceTab } from "@/components/command/finance-tab";
import { PartnersTab } from "@/components/command/partners-tab";
import { TodayTab } from "@/components/command/today-tab";
import {
  BusinessTab,
  ClientsTab,
  ExpensesTab,
  HrTab,
  OperationTab,
  PipelineTab,
  RenewalsTab,
} from "@/components/command/tabs";
import { PageHeader } from "@/components/shared/page-header";
import { LinkTabs } from "@/components/shared/link-tabs";
import { KpiTile } from "@/components/shared/kpi-tile";
import { AttentionList } from "@/components/shared/attention-list";
import { PipelineChart } from "@/components/shared/pipeline-chart";
import { Card, CardHeader } from "@/components/ui/card";
import { Callout, StatusBadge, dueTone } from "@/components/ui/status";
import { TAB_LABELS, isCommandTab, type CommandTab } from "@/lib/command";
import { formatDate, formatDateTime, localTime, relativeDue } from "@/lib/dates";
import { formatMoney, formatMoneyCompact } from "@/lib/money";

export const metadata: Metadata = { title: getRoute("command.home").route.label };

const VIEWS = [
  { key: "today", label: "Today" },
  { key: "week", label: "This week" },
  { key: "month", label: "This month" },
] as const;
type View = (typeof VIEWS)[number]["key"];

function greeting(now: Date): string {
  const h = Number(localTime(now).slice(0, 2));
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

type SearchParams = Record<string, string | string[] | undefined>;

export default async function CommandPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const actor = await requirePage("app", "command.home");
  const raw = await searchParams;
  // A repeated parameter arrives as a list; only single values mean anything here.
  const sp = Object.fromEntries(
    Object.entries(raw).filter((e): e is [string, string] => typeof e[1] === "string"),
  ) as CommandParams;
  const tabs = await visibleTabs(actor);
  const tabBar =
    tabs.length > 0 ? (
      <LinkTabs
        label="Command Centre tabs"
        current={isCommandTab(sp.tab) ? sp.tab : "home"}
        items={[
          { key: "home", label: actor.isOwner ? "Today" : "My Day", href: "/command" },
          ...tabs.map((t) => ({ key: t, label: TAB_LABELS[t], href: `/command?tab=${t}` })),
        ]}
      />
    ) : null;
  if (isCommandTab(sp.tab)) return <TabPage actor={actor} tab={sp.tab} params={sp} tabBar={tabBar} />;
  const view: View = VIEWS.some((v) => v.key === sp.view) ? (sp.view as View) : "today";
  // MGT-S8: only the Owner sees the CEO dashboard; everyone else lands on their own My Day. The tabs open by role (E-61).
  return actor.isOwner ? (
    <CeoDashboard actor={actor} view={view} tabBar={tabBar} />
  ) : (
    <MyDayView actor={actor} view={view === "month" ? "today" : view} tabBar={tabBar} />
  );
}

const TAB_HINTS: Record<CommandTab, string> = {
  today: "The team's day: overdue work, meetings, renewals and the pipeline.",
  partners: "Orders, delivery, commission and payouts per partner.",
  pipeline: "Lead to full payment, with the follow-ups. Each step moves by itself when the work happens.",
  business: "The sales journey by team and member, and what it brought in.",
  operation: "Every project from sale to after-service.",
  clients: "Every client with stage, services, balance and next payment.",
  hr: "The management, sales, back office and admin teams.",
  finance: "Salary, commission, incentive, bonus and promotion by person.",
  renewals: "Domains, hosting, licences and contracts by days left.",
  expenses: "One-off and recurring expenses with their approval status.",
};

const TABS: Record<CommandTab, typeof BusinessTab> = {
  today: TodayTab,
  partners: PartnersTab,
  pipeline: PipelineTab,
  business: BusinessTab,
  operation: OperationTab,
  clients: ClientsTab,
  hr: HrTab,
  finance: FinanceTab,
  renewals: RenewalsTab,
  expenses: ExpensesTab,
};

/** One Command Centre tab (v1.1 16A). The service decides who may read it; a refusal is the 403 page. */
async function TabPage({
  actor,
  tab,
  params,
  tabBar,
}: {
  actor: UserActor;
  tab: CommandTab;
  params: CommandParams;
  tabBar: React.ReactNode;
}) {
  const now = new Date();
  const { financialYearStartMonth: startMonth } = await getSetting(prisma, "command.dashboard");
  const props = {
    actor,
    params,
    startMonth,
    now,
    filters: {
      period: params.period,
      from: params.from,
      to: params.to,
      teamId: params.team,
      memberId: params.member,
      productId: params.product,
      partnerId: params.partner,
      state: params.state,
    },
  };
  let body: React.ReactNode;
  try {
    // Awaited here, not rendered as components, so a refusal or a bad filter is caught by this page.
    body = await TABS[tab](props);
  } catch (e) {
    if (e instanceof ForbiddenError) forbidden();
    if (!(e instanceof ValidationError)) throw e;
    body = (
      <Callout tone="warning" role="alert" title={e.message}>
        <Link href={`/command?tab=${tab}`} className="underline">
          Show the year to date
        </Link>
      </Callout>
    );
  }
  return (
    <>
      <PageHeader
        eyebrow="Command Centre · Ch.02"
        title={TAB_LABELS[tab]}
        description={TAB_HINTS[tab]}
        icon="gauge"
        accent="management"
      />
      <div className="mx-auto flex max-w-7xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        {tabBar}
        {body}
      </div>
    </>
  );
}

async function CeoDashboard({ actor, view, tabBar }: { actor: UserActor; view: View; tabBar: React.ReactNode }) {
  const now = new Date();
  const d = await ceoDashboard(actor, now);
  const { route } = getRoute("command.home");
  return (
    <>
      <PageHeader
        eyebrow="Command Centre · Ch.02"
        title={`${greeting(now)}, ${actor.name.split(" ")[0]}`}
        description={`${formatDate(now)} — today's priorities, the pipeline and what needs you.`}
        icon="gauge"
        accent="management"
      />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        {tabBar}
        {d.lapsed.length > 0 && (
          <Callout
            tone="danger"
            role="alert"
            title={`${d.lapsed.length} renewal${d.lapsed.length === 1 ? "" : "s"} lapsed — renew today`}
          >
            {d.lapsed.map((r, i) => (
              <span key={r.id}>
                {i > 0 && ", "}
                <Link href={`/renewals/${r.id}`} className="underline">
                  {r.name}
                </Link>{" "}
                (due {formatDate(r.renewalDate, "UTC")})
              </span>
            ))}
          </Callout>
        )}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <KpiTile
            label="Revenue this month"
            value={monthMoney(d, "finance.revenue")}
            hint={`Collected ${monthMoney(d, "finance.revenue_collected")}`}
            href="/finance/invoices"
            accent="finance"
          />
          <KpiTile
            label="Receivables"
            value={monthMoney(d, "finance.outstanding")}
            href="/finance/invoices?view=outstanding"
            accent="finance"
          />
          <KpiTile
            label="Open pipeline"
            value={monthMoney(d, "sales.pipeline_value")}
            hint={`Weighted ${monthMoney(d, "sales.pipeline_weighted")}`}
            href="/command?tab=pipeline"
            accent="crm"
          />
          <KpiTile
            label="Partner payable"
            value={formatMoneyCompact(d.partnerPayable)}
            href="/command?tab=partners"
            accent="finance"
          />
        </div>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <KpiTile
            label="Overdue tasks"
            value={d.tiles.overdueTasks}
            href="/tasks?view=team"
            accent="management"
            alert={d.tiles.overdueTasks > 0}
          />
          <KpiTile
            label="Meetings today"
            value={d.tiles.meetingsToday}
            href="/crm/activities?view=all&type=meeting"
            accent="crm"
          />
          <KpiTile
            label="Pending approvals"
            value={d.tiles.pendingApprovals}
            href="/approvals"
            accent="management"
            alert={d.tiles.pendingApprovals > 0}
          />
          <KpiTile label="Renewals ≤ 30 days" value={d.tiles.renewals30} href="/renewals?view=30" accent="renewals" />
        </div>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-5">
          <Card className="lg:col-span-3">
            <CardHeader title="Pipeline by stage" description="Open projects now; Won and Lost closed this month" />
            <PipelineChart
              bars={d.pipeline}
              caption="Number of projects per stage — hover or focus a bar for its LKR value."
            />
          </Card>
          <Card className="lg:col-span-2">
            <CardHeader title="Needs your attention" description="Overdue first, then by due date" />
            <AttentionList
              items={d.attention}
              now={now}
              empty={route.emptyState.title + " " + route.emptyState.nextAction}
            />
          </Card>
        </div>

        <LinkTabs
          label="Dashboard period"
          current={view}
          items={VIEWS.map((v) => ({
            key: v.key,
            label: v.label,
            href: v.key === "today" ? "/command" : `/command?view=${v.key}`,
          }))}
        />

        {view === "today" && <TodayView d={d} now={now} />}
        {view === "week" && <WeekView d={d} now={now} />}
        {view === "month" && <MonthView d={d} />}
      </div>
    </>
  );
}

type Ceo = Awaited<ReturnType<typeof ceoDashboard>>;

function TodayView({ d, now }: { d: Ceo; now: Date }) {
  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
      <Card>
        <CardHeader title="Overdue and due today" description="Every task across the team" />
        {d.today.overdueTasks.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing overdue or due today.</p>
        ) : (
          <ul className="flex flex-col gap-2 text-sm">
            {d.today.overdueTasks.map((t) => (
              <li key={t.id} className="flex items-start justify-between gap-3">
                <Link href={`/tasks?focus=${t.id}`} className="hover:underline">
                  {t.title}
                  <span className="block text-xs text-muted-foreground">{t.owner?.name ?? "No owner"}</span>
                </Link>
                <StatusBadge tone={dueTone(t.dueAt, now)}>{relativeDue(t.dueAt!, now)}</StatusBadge>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card>
        <CardHeader title="Today's meetings" description="Meetings and visits logged or scheduled in CRM" />
        {d.today.meetings.length === 0 ? (
          <p className="text-sm text-muted-foreground">No meetings today.</p>
        ) : (
          <ul className="flex flex-col gap-2 text-sm">
            {d.today.meetings.map((m) => (
              <li key={m.id}>
                <span className="font-medium tabular-nums">{localTime(m.occurredAt)}</span> {m.subject}
                <span className="block text-xs text-muted-foreground">
                  {m.company.name} · {m.owner.name}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card>
        <CardHeader title="Approvals waiting" description="Urgent and overdue first." />
        {d.today.urgentApprovals.length === 0 ? (
          <p className="text-sm text-muted-foreground">No approvals waiting.</p>
        ) : (
          <ul className="flex flex-col gap-2 text-sm">
            {d.today.urgentApprovals.map((a) => (
              <li key={a.id} className="flex items-start justify-between gap-3">
                <Link href={`/approvals?focus=${a.id}`} className="hover:underline">
                  {a.title}
                  <span className="block text-xs text-muted-foreground">
                    {a.requestedBy.name}
                    {a.amount ? ` · ${formatMoney(a.amount, a.currency ?? "LKR")}` : ""}
                  </span>
                </Link>
                {a.priority !== "normal" && <StatusBadge tone="danger">{a.priority}</StatusBadge>}
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card>
        <CardHeader title="Payments due today" description="Invoices to collect and renewals to pay" />
        {d.today.invoicesDue.length === 0 && d.today.renewalsDue.length === 0 ? (
          <p className="text-sm text-muted-foreground">No payments due today.</p>
        ) : (
          <ul className="flex flex-col gap-2 text-sm">
            {d.today.invoicesDue.map((i) => (
              <li key={i.id} className="flex items-start justify-between gap-3">
                <Link href={`/finance/invoices/${i.id}`} className="hover:underline">
                  Collect {i.number} — {i.company.name}
                  <span className="block text-xs text-muted-foreground">
                    {formatMoney(i.total.minus(i.amountPaid).minus(i.creditApplied), i.currency)} outstanding
                  </span>
                </Link>
                <StatusBadge tone="danger">Due {formatDate(i.dueDate, "UTC")}</StatusBadge>
              </li>
            ))}
            {d.today.renewalsDue.map((r) => (
              <li key={r.id} className="flex items-start justify-between gap-3">
                <Link href={`/renewals/${r.id}`} className="hover:underline">
                  Renew {r.name}
                  <span className="block text-xs text-muted-foreground">
                    {r.provider} · {formatMoney(r.cost, r.currency)}
                  </span>
                </Link>
                <StatusBadge tone={r.status === "lapsed" ? "danger" : "warning"}>
                  {r.status === "lapsed" ? "Lapsed" : "Due today"}
                </StatusBadge>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

function WeekView({ d, now }: { d: Ceo; now: Date }) {
  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
      <Card>
        <CardHeader title="Follow-ups this week" description="Open projects whose next action falls this week" />
        {d.week.followUps.length === 0 ? (
          <p className="text-sm text-muted-foreground">No follow-ups due this week.</p>
        ) : (
          <ul className="flex flex-col gap-2 text-sm">
            {d.week.followUps.map((o) => (
              <li key={o.id} className="flex items-start justify-between gap-3">
                <Link href={`/crm/opportunities/${o.id}`} className="hover:underline">
                  {o.company.name}: {o.nextAction}
                  <span className="block text-xs text-muted-foreground">{o.owner.name}</span>
                </Link>
                <StatusBadge tone={dueTone(o.nextActionDueAt, now)}>{relativeDue(o.nextActionDueAt!, now)}</StatusBadge>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card>
        <CardHeader title="Proposals" description="Waiting for the client, or drafts to send this week" />
        {d.week.proposals.length === 0 ? (
          <p className="text-sm text-muted-foreground">No proposals in progress.</p>
        ) : (
          <ul className="flex flex-col gap-2 text-sm">
            {d.week.proposals.map((p) => (
              <li key={p.id} className="flex items-start justify-between gap-3">
                <Link href={`/crm/proposals/${p.id}`} className="hover:underline">
                  {p.number} v{p.revision} — {p.opportunity.company.name}
                  <span className="block text-xs text-muted-foreground">{formatMoney(p.amount, p.currency)}</span>
                </Link>
                {p.followUpDueAt && (p.status === "sent" || p.status === "viewed") ? (
                  <StatusBadge tone={dueTone(p.followUpDueAt, now)}>
                    Follow up {relativeDue(p.followUpDueAt, now)}
                  </StatusBadge>
                ) : (
                  <StatusBadge tone="neutral">
                    {p.status === "internal_review" ? "Discount approval" : "Draft"}
                  </StatusBadge>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card>
        <CardHeader title="Project deadlines" description="Milestones due this week" />
        {d.week.milestones.length === 0 ? (
          <p className="text-sm text-muted-foreground">No milestones due this week.</p>
        ) : (
          <ul className="flex flex-col gap-2 text-sm">
            {d.week.milestones.map((m) => (
              <li key={m.id} className="flex items-start justify-between gap-3">
                <Link href={`/ops/projects/${m.project.id}`} className="hover:underline">
                  {m.project.name}: {m.name}
                </Link>
                <StatusBadge tone="warning">{formatDate(m.dueDate, "UTC")}</StatusBadge>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card>
        <CardHeader title="Team actions" description="Open tasks due by the end of the week, per person" />
        {d.week.staff.length === 0 ? (
          <p className="text-sm text-muted-foreground">No team tasks due this week.</p>
        ) : (
          <ul className="flex flex-col gap-2 text-sm">
            {d.week.staff.map((s) => (
              <li key={s.ownerId} className="flex items-center justify-between gap-3">
                <span>{s.name}</span>
                <span className="flex gap-2">
                  <StatusBadge tone="neutral">{s.dueThisWeek} this week</StatusBadge>
                  {s.overdue > 0 && <StatusBadge tone="danger">{s.overdue} overdue</StatusBadge>}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

const monthMoney = (d: Ceo, key: string) => {
  const value = d.month.kpis.find((k) => k.kpi.key === key)?.value;
  return value ? formatMoneyCompact(value) : "—";
};

function MonthView({ d }: { d: Ceo }) {
  const v = (key: string) => d.month.kpis.find((k) => k.kpi.key === key);
  const money = (key: string) => monthMoney(d, key);
  const pctOf = (key: string) => {
    const k = v(key);
    return k?.value ? `${k.value.toString()}%` : "—";
  };
  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <KpiTile
          label="Revenue (invoiced)"
          value={money("finance.revenue")}
          hint={`Collected ${money("finance.revenue_collected")}`}
          href="/finance/invoices"
          accent="finance"
        />
        <KpiTile label="Expenses" value={money("finance.expenses")} href="/finance/expenses" accent="finance" />
        <KpiTile
          label="Net position"
          value={money("finance.net_position")}
          hint="Revenue − all expenses incl. payroll"
          accent="finance"
        />
        <KpiTile
          label="Outstanding invoices"
          value={money("finance.outstanding")}
          href="/finance/invoices?view=outstanding"
          accent="finance"
        />
        <KpiTile
          label="New leads"
          value={v("sales.new_leads")?.value?.toString() ?? "—"}
          href="/crm/leads"
          accent="crm"
        />
        <KpiTile label="Closed revenue" value={money("sales.closed_revenue")} accent="crm" />
        <KpiTile
          label="Win rate"
          value={pctOf("sales.win_rate")}
          hint="Won ÷ (won + lost) closed this month"
          accent="crm"
        />
        <KpiTile
          label="Weighted pipeline"
          value={money("sales.pipeline_weighted")}
          href="/crm/opportunities"
          accent="crm"
        />
      </div>
      <Card>
        <CardHeader
          title={`Renewals in ${d.periods.month.label}`}
          description={`Next 90 days: ${money("renewals.value_90")}`}
        />
        {d.month.renewals.length === 0 ? (
          <p className="text-sm text-muted-foreground">No renewals fall in this month.</p>
        ) : (
          <ul className="flex flex-col gap-2 text-sm">
            {d.month.renewals.map((r) => (
              <li key={r.id} className="flex items-start justify-between gap-3">
                <Link href={`/renewals/${r.id}`} className="hover:underline">
                  {r.name}
                  <span className="block text-xs text-muted-foreground">
                    {r.provider} · {formatMoney(r.cost, r.currency)}
                  </span>
                </Link>
                <StatusBadge tone={r.status === "lapsed" ? "danger" : "neutral"}>
                  {formatDate(r.renewalDate, "UTC")}
                </StatusBadge>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <p className="text-sm text-muted-foreground">
        All KPIs, by domain:{" "}
        <Link href="/dashboards" className="underline underline-offset-4">
          Dashboards
        </Link>
      </p>
    </div>
  );
}

async function MyDayView({
  actor,
  view,
  tabBar,
}: {
  actor: UserActor;
  view: "today" | "week";
  tabBar: React.ReactNode;
}) {
  const now = new Date();
  const d = await myDay(actor, now);
  const list = view === "today" ? d.today : d.thisWeek;
  return (
    <>
      <PageHeader
        eyebrow="My Day · MGT-11"
        title={`${greeting(now)}, ${actor.name.split(" ")[0]}`}
        description={`${formatDate(now)} — your own tasks, follow-ups and approvals.`}
        icon="gauge"
        accent="management"
      />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        {tabBar}
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <KpiTile
            label="Overdue"
            value={d.counts.overdue}
            href="/tasks"
            accent="management"
            alert={d.counts.overdue > 0}
          />
          <KpiTile label="Due today" value={d.counts.today} href="/tasks" accent="management" />
          <KpiTile label="Later this week" value={d.counts.thisWeek} href="/tasks" accent="management" />
          <KpiTile
            label="Approvals for me"
            value={d.counts.approvals}
            href="/approvals"
            accent="management"
            alert={d.counts.approvals > 0}
          />
        </div>
        <LinkTabs
          label="My Day period"
          current={view}
          items={[
            { key: "today", label: "Today", href: "/command" },
            { key: "week", label: "This week", href: "/command?view=week" },
          ]}
        />
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader title={view === "today" ? "My tasks — overdue and today" : "My tasks — later this week"} />
            {list.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {view === "today" ? "Nothing due today. " : "Nothing else due this week. "}
                <Link href="/tasks" className="underline">
                  Plan your next task
                </Link>
                .
              </p>
            ) : (
              <ul className="flex flex-col gap-2 text-sm">
                {list.map((t) => (
                  <li key={t.id} className="flex items-start justify-between gap-3">
                    <Link href={`/tasks?focus=${t.id}`} className="hover:underline">
                      {t.title}
                      <span className="block text-xs text-muted-foreground capitalize">
                        {t.type.replace("_", " ")}
                        {t.priority !== "normal" ? ` · ${t.priority}` : ""}
                      </span>
                    </Link>
                    <StatusBadge tone={dueTone(t.dueAt, now)}>
                      {view === "today" ? relativeDue(t.dueAt!, now) : formatDateTime(t.dueAt!)}
                    </StatusBadge>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card>
            <CardHeader
              title="Needs your attention"
              description="Follow-ups, first contacts, approvals, renewals and tickets that are yours"
            />
            <AttentionList items={d.attention} now={now} empty="Nothing else is waiting on you this week." />
          </Card>
        </div>
        {d.counts.delegated > 0 && (
          <p className="text-sm text-muted-foreground">
            You delegated {d.counts.delegated} open task{d.counts.delegated === 1 ? "" : "s"} —{" "}
            <Link href="/tasks?view=delegated" className="underline underline-offset-4">
              see their status
            </Link>
            .
          </p>
        )}
      </div>
    </>
  );
}
