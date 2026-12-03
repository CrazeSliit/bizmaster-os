import type { Metadata } from "next";
import Link from "next/link";
import type { RenewalKind } from "@prisma/client";
import { getRoute } from "@/config/modules";
import { TIME_ZONE } from "@/config/brand";
import { requirePage } from "@/server/auth/next";
import { hasArea } from "@/server/policies/access";
import { prisma } from "@/server/db";
import { activeUserOptions } from "@/server/services/users";
import {
  KIND_LABELS,
  RENEWAL_KINDS,
  VIEW_LABELS,
  listAudits,
  listRenewals,
  renewalCounts,
  renewalsInMonth,
  type RenewalView,
} from "@/server/services/renewals";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState } from "@/components/shared/empty-state";
import { KpiTile } from "@/components/shared/kpi-tile";
import { LinkTabs } from "@/components/shared/link-tabs";
import { Disclosure } from "@/components/shared/disclosure";
import { Card, CardHeader, TableWrap, td, th } from "@/components/ui/card";
import { Field, Input, Select } from "@/components/ui/form";
import { Button } from "@/components/ui/button";
import { StatusBadge, dueTone, type Tone } from "@/components/ui/status";
import { Badge } from "@/components/ui/badge";
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { addDaysToKey, toDateKey } from "@/lib/workdays";
import { cn } from "@/lib/utils";
import { createRenewalAction } from "./actions";
import { AuditPanel, BulkDomainsForm } from "./forms";
import { RenewalForm } from "./renewal-form";

export const metadata: Metadata = { title: getRoute("renewals.home").route.label };

type Search = { tab?: string; view?: string; kind?: string; q?: string; month?: string };

const STATUS_TONE: Record<string, Tone> = {
  draft: "neutral",
  active: "info",
  reviewing: "info",
  budget_confirmed: "info",
  payment_prepared: "warning",
  due: "danger",
  lapsed: "danger",
  cancelled: "neutral",
};

const statusLabel = (s: string) => s.replace(/_/g, " ");

export default async function RenewalsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const actor = await requirePage("app", "renewals.home");
  const sp = await searchParams;
  const tab = ["register", "calendar", "audit", "add"].includes(sp.tab ?? "") ? sp.tab! : "register";
  const canEdit = hasArea(actor, "renewals", "full");
  const view = (Object.keys(VIEW_LABELS).includes(sp.view ?? "") ? sp.view : "all") as RenewalView;
  const kind = (RENEWAL_KINDS as readonly string[]).includes(sp.kind ?? "") ? (sp.kind as RenewalKind) : undefined;
  const now = new Date();
  const todayKey = toDateKey(now, TIME_ZONE);
  const counts = await renewalCounts(actor, now);
  const { route } = getRoute("renewals.home");
  const qs = (patch: Record<string, string | undefined>) => {
    const p = new URLSearchParams(Object.entries({ ...sp, ...patch }).filter(([, v]) => v) as [string, string][]);
    return `/renewals?${p.toString()}`;
  };

  return (
    <>
      <PageHeader
        eyebrow="Renewals · Ch.06"
        title={route.label}
        description={route.purpose}
        icon="refresh-cw"
        accent="renewals"
      />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
          <KpiTile
            label="Due ≤ 30 days"
            value={counts.due30}
            hint={formatMoney(counts.totalValue30)}
            href={qs({ tab: "register", view: "due30" })}
            accent="renewals"
          />
          <KpiTile
            label="Due ≤ 90 days"
            value={counts.due90}
            href={qs({ tab: "register", view: "due90" })}
            accent="renewals"
          />
          <KpiTile
            label="Unpaid (due / lapsed)"
            value={counts.unpaid}
            href={qs({ tab: "register", view: "unpaid" })}
            alert={counts.unpaid > 0}
          />
          <KpiTile
            label="Personal account"
            value={counts.personal}
            href={qs({ tab: "register", view: "personal" })}
            alert={counts.personal > 0}
          />
          <KpiTile
            label="No owner / drafts"
            value={counts.no_owner}
            href={qs({ tab: "register", view: "no_owner" })}
            alert={counts.no_owner > 0}
          />
        </div>

        <LinkTabs
          label="Renewals sections"
          current={tab}
          items={[
            { key: "register", label: "Register", href: qs({ tab: "register" }) },
            { key: "calendar", label: "Calendar", href: qs({ tab: "calendar" }) },
            { key: "audit", label: "Quarterly audit", href: qs({ tab: "audit" }) },
            ...(canEdit ? [{ key: "add", label: "Add renewals", href: qs({ tab: "add" }) }] : []),
          ]}
        />

        {tab === "register" && (
          <Register
            actor={actor}
            view={view}
            kind={kind}
            q={sp.q}
            counts={counts}
            qs={qs}
            todayKey={todayKey}
            canEdit={canEdit}
          />
        )}
        {tab === "calendar" && <CalendarView actor={actor} month={sp.month} todayKey={todayKey} />}
        {tab === "audit" && <AuditView actor={actor} canEdit={canEdit} />}
        {tab === "add" && canEdit && <AddRenewals actor={actor} todayKey={todayKey} />}
      </div>
    </>
  );
}

async function Register({
  actor,
  view,
  kind,
  q,
  counts,
  qs,
  todayKey,
  canEdit,
}: {
  actor: Awaited<ReturnType<typeof requirePage>>;
  view: RenewalView;
  kind?: RenewalKind;
  q?: string;
  counts: Awaited<ReturnType<typeof renewalCounts>>;
  qs: (p: Record<string, string | undefined>) => string;
  todayKey: string;
  canEdit: boolean;
}) {
  const rows = await listRenewals(actor, { view, kind, q });
  const { route } = getRoute("renewals.home");
  const views: RenewalView[] = [
    "all",
    "due30",
    "due60",
    "due90",
    "unpaid",
    "no_owner",
    "personal",
    "drafts",
    "cancelled",
  ];
  return (
    <div className="flex flex-col gap-4">
      <LinkTabs
        label="Renewal views"
        current={view}
        items={views.map((v) => ({
          key: v,
          label: VIEW_LABELS[v],
          href: qs({ view: v }),
          count: v in counts ? (counts[v as keyof typeof counts] as number) : undefined,
        }))}
      />
      <form method="get" className="flex flex-wrap items-end gap-3" aria-label="Filter renewals">
        <input type="hidden" name="tab" value="register" />
        <input type="hidden" name="view" value={view} />
        <Field label="Kind" htmlFor="kind" className="w-44">
          <Select id="kind" name="kind" defaultValue={kind ?? ""}>
            <option value="">All kinds</option>
            {RENEWAL_KINDS.map((k) => (
              <option key={k} value={k}>
                {KIND_LABELS[k]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Search" htmlFor="q" className="min-w-48 flex-1">
          <Input id="q" name="q" defaultValue={q} placeholder="Name, provider or REN number" />
        </Field>
        <Button type="submit" variant="outline">
          Filter
        </Button>
      </form>
      {rows.length === 0 ? (
        <EmptyState
          icon="refresh-cw"
          title={view === "all" && !q && !kind ? route.emptyState.title : "Nothing in this view."}
          nextAction={canEdit ? route.emptyState.nextAction : "Renewals appear here once Admin/Ops adds them."}
        >
          {canEdit && view === "all" && (
            <Link href={qs({ tab: "add" })} className="text-sm font-medium underline underline-offset-4">
              Open the domain wizard
            </Link>
          )}
        </EmptyState>
      ) : (
        <Card>
          <TableWrap label="Renewals">
            <thead>
              <tr>
                <th className={th}>Renewal</th>
                <th className={th}>Kind</th>
                <th className={th}>Owner</th>
                <th className={th}>Renewal date</th>
                <th className={th}>Cost</th>
                <th className={th}>Status</th>
                <th className={th}>Next action</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const key = r.renewalDate.toISOString().slice(0, 10);
                const days = Math.round((Date.parse(key) - Date.parse(todayKey)) / 86400_000);
                return (
                  <tr key={r.id}>
                    <td className={td}>
                      <Link href={`/renewals/${r.id}`} className="font-medium underline-offset-4 hover:underline">
                        {r.name}
                      </Link>
                      <span className="block text-xs text-muted-foreground">
                        {r.number} · {r.provider}
                      </span>
                      <span className="mt-1 flex flex-wrap gap-1">
                        {!r.registeredToCompanyAccount && <StatusBadge tone="danger">Personal account</StatusBadge>}
                        {r.autoRenew && <Badge variant="outline">Auto-renew</Badge>}
                        {r.ownership === "client_billable" && <Badge variant="outline">Client-billable</Badge>}
                      </span>
                    </td>
                    <td className={td}>{KIND_LABELS[r.kind]}</td>
                    <td className={td}>
                      {r.owner ? (
                        <span className={cn(r.owner.status !== "active" && "line-through")}>{r.owner.name}</span>
                      ) : (
                        <StatusBadge tone="danger">No owner</StatusBadge>
                      )}
                    </td>
                    <td className={`${td} whitespace-nowrap`}>
                      <StatusBadge tone={r.status === "cancelled" ? "neutral" : dueTone(new Date(`${key}T12:00:00Z`))}>
                        {formatDate(r.renewalDate, "UTC")}
                      </StatusBadge>
                      {r.status !== "cancelled" && (
                        <span className="block text-xs text-muted-foreground">
                          {days < 0 ? `${-days} days ago` : days === 0 ? "today" : `in ${days} days`}
                        </span>
                      )}
                    </td>
                    <td className={`${td} whitespace-nowrap tabular-nums`}>{formatMoney(r.cost, r.currency)}</td>
                    <td className={td}>
                      <StatusBadge tone={STATUS_TONE[r.status] ?? "neutral"}>{statusLabel(r.status)}</StatusBadge>
                    </td>
                    <td className={td}>
                      {r.nextAction}
                      {r.nextActionDueAt && (
                        <span className="block text-xs text-muted-foreground">by {formatDate(r.nextActionDueAt)}</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </TableWrap>
        </Card>
      )}
    </div>
  );
}

async function CalendarView({
  actor,
  month,
  todayKey,
}: {
  actor: Awaited<ReturnType<typeof requirePage>>;
  month?: string;
  todayKey: string;
}) {
  const ym = month && /^\d{4}-\d{2}$/.test(month) ? month : todayKey.slice(0, 7);
  const [y, m] = ym.split("-").map(Number);
  const items = await renewalsInMonth(actor, y, m);
  const first = `${ym}-01`;
  const startDow = (new Date(`${first}T00:00:00Z`).getUTCDay() + 6) % 7; // Monday = 0
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const cells = Array.from({ length: Math.ceil((startDow + daysInMonth) / 7) * 7 }, (_, i) => i - startDow + 1);
  const prev = addDaysToKey(first, -1).slice(0, 7);
  const next = addDaysToKey(`${ym}-${String(daysInMonth).padStart(2, "0")}`, 1).slice(0, 7);
  const label = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }).format(
    new Date(`${first}T00:00:00Z`),
  );
  return (
    <Card>
      <CardHeader
        title={label}
        description={`${items.length} renewal${items.length === 1 ? "" : "s"} this month`}
        action={
          <div className="flex gap-2">
            <Link
              href={`/renewals?tab=calendar&month=${prev}`}
              className="rounded-xl border border-border px-3 py-2 text-sm hover:bg-muted"
            >
              ← Previous
            </Link>
            <Link
              href={`/renewals?tab=calendar&month=${next}`}
              className="rounded-xl border border-border px-3 py-2 text-sm hover:bg-muted"
            >
              Next →
            </Link>
          </div>
        }
      />
      <div className="-mx-5 overflow-x-auto px-5">
        <div
          className="grid min-w-[640px] grid-cols-7 gap-px overflow-hidden rounded-xl border border-border bg-border text-xs"
          role="grid"
          aria-label={`Renewals in ${label}`}
        >
          {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => (
            <div key={d} role="columnheader" className="bg-muted px-2 py-1 font-semibold text-muted-foreground">
              {d}
            </div>
          ))}
          {cells.map((day, i) => {
            const inMonth = day >= 1 && day <= daysInMonth;
            const key = inMonth ? `${ym}-${String(day).padStart(2, "0")}` : "";
            const dayItems = inMonth ? items.filter((it) => it.renewalDate.toISOString().slice(0, 10) === key) : [];
            return (
              <div
                key={i}
                role="gridcell"
                className={cn(
                  "min-h-20 bg-card p-1.5",
                  !inMonth && "bg-muted/40",
                  key === todayKey && "ring-2 ring-ring ring-inset",
                )}
              >
                {inMonth && <span className="text-muted-foreground">{day}</span>}
                <ul className="mt-1 flex flex-col gap-1">
                  {dayItems.map((it) => (
                    <li key={it.id}>
                      <Link
                        href={`/renewals/${it.id}`}
                        className="block truncate rounded-md border-l-2 border-l-module-renewals bg-muted px-1.5 py-0.5 hover:bg-accent-soft"
                        title={`${it.name} · ${KIND_LABELS[it.kind]}`}
                      >
                        {it.name}
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
      </div>
    </Card>
  );
}

async function AuditView({ actor, canEdit }: { actor: Awaited<ReturnType<typeof requirePage>>; canEdit: boolean }) {
  const audits = await listAudits(actor);
  return (
    <AuditPanel
      canEdit={canEdit}
      audits={audits.map((a) => ({
        id: a.id,
        period: a.period,
        status: a.status,
        items: a.items.map((i) => ({
          id: i.id,
          renewalId: i.renewal.id,
          name: i.renewal.name,
          kind: KIND_LABELS[i.renewal.kind],
          cost: formatMoney(i.renewal.cost, i.renewal.currency),
          seats: i.renewal.seats,
          outcome: i.outcome,
          valueScore: i.valueScore,
          stillUsed: i.stillUsed,
        })),
      }))}
    />
  );
}

async function AddRenewals({ actor, todayKey }: { actor: Awaited<ReturnType<typeof requirePage>>; todayKey: string }) {
  const [users, units, clients] = await Promise.all([
    activeUserOptions(actor),
    prisma.businessUnit.findMany({
      where: { active: true },
      select: { id: true, name: true },
      orderBy: { sortOrder: "asc" },
    }),
    prisma.company.findMany({
      where: { isClient: true, deletedAt: null },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
  ]);
  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader
          title="Create the renewals register — domains first (REN-09)"
          description="Paste one domain per line. Optionally add the renewal date, provider and cost: agentbizny.com, 2027-06-01, Hostinger, 3200. Lines without a date or an owner become drafts to complete."
        />
        <BulkDomainsForm users={users} />
      </Card>
      <Disclosure title="Add one renewal" defaultOpen>
        <RenewalForm
          action={createRenewalAction}
          users={users}
          units={units}
          clients={clients}
          submitLabel="Add renewal"
          values={{
            kind: "domain",
            name: "",
            provider: "",
            ownerId: actor.userId,
            ownership: "company",
            cost: "",
            currency: "LKR",
            billingCycle: "annual",
            renewalDate: addDaysToKey(todayKey, 365),
            autoRenew: false,
            registeredToCompanyAccount: true,
          }}
        />
      </Disclosure>
    </div>
  );
}
