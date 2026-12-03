import type { Metadata } from "next";
import { getRoute } from "@/config/modules";
import { requirePage } from "@/server/auth/next";
import { GOAL_METRICS, listGoals } from "@/server/services/goals";
import { activeUserOptions } from "@/server/services/users";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState } from "@/components/shared/empty-state";
import { Disclosure } from "@/components/shared/disclosure";
import { LinkTabs } from "@/components/shared/link-tabs";
import { Card } from "@/components/ui/card";
import { StatusBadge, type Tone } from "@/components/ui/status";
import { formatMoney } from "@/lib/money";
import { periodContaining, shiftPeriod, type Period } from "@/lib/periods";
import { cn } from "@/lib/utils";
import { GoalEditForm, GoalForm, type PeriodOptions } from "./forms";

export const metadata: Metadata = { title: getRoute("command.goals").route.label };

function range(kind: Period["kind"], now: Date, back: number, ahead: number) {
  const out: { key: string; label: string }[] = [];
  const current = periodContaining(kind, now);
  for (let i = -back; i <= ahead; i++) {
    const p = shiftPeriod(current, i);
    out.push({ key: p.key, label: i === 0 ? `${p.label} (current)` : p.label });
  }
  return out;
}

function show(value: { toString(): string } | null, unit: string): string {
  if (value === null) return "—";
  if (unit === "lkr") return formatMoney(value.toString());
  if (unit === "pct") return `${value.toString()}%`;
  return Number(value.toString()).toLocaleString("en-US");
}

const TONE: Record<string, Tone> = {
  "On track": "success",
  Achieved: "success",
  Behind: "warning",
  Missed: "danger",
  "Not started": "neutral",
  Archived: "neutral",
};
const FILL: Record<string, string> = {
  "On track": "bg-status-success",
  Achieved: "bg-status-success",
  Behind: "bg-status-warning",
  Missed: "bg-status-danger",
};

export default async function GoalsPage({ searchParams }: { searchParams: Promise<{ view?: string }> }) {
  const actor = await requirePage("app", "command.goals");
  const sp = await searchParams;
  const now = new Date();
  const views = [
    { key: "quarter", label: "This quarter", period: periodContaining("quarter", now) },
    { key: "month", label: "This month", period: periodContaining("month", now) },
    { key: "year", label: "This year", period: periodContaining("year", now) },
    { key: "all", label: "All active", period: null },
  ] as const;
  const view = views.find((v) => v.key === sp.view) ?? views[0];
  const full = actor.access.mgmt === "full";
  const [goals, users] = await Promise.all([
    listGoals(actor, { periodKey: view.period?.key }, now),
    full ? activeUserOptions(actor) : Promise.resolve([]),
  ]);
  const { route } = getRoute("command.goals");
  const periods: PeriodOptions = {
    month: range("month", now, 1, 5),
    quarter: range("quarter", now, 1, 3),
    year: range("year", now, 0, 1),
  };
  const parents = full
    ? (await listGoals(actor, {}, now))
        .filter((g) => g.period !== "month")
        .map((g) => ({ id: g.id, name: `${g.title} (${g.period})` }))
    : [];

  return (
    <>
      <PageHeader
        eyebrow="Command Centre · Ch.02"
        title={route.label}
        description={route.purpose}
        icon="target"
        accent="management"
      />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        {full && (
          <Disclosure title="Set a goal" icon="plus" defaultOpen={goals.length === 0}>
            <GoalForm
              users={users}
              me={actor.userId}
              periods={periods}
              metrics={GOAL_METRICS.map((m) => ({ key: m.key, label: m.label, unit: m.unit }))}
              parents={parents}
            />
          </Disclosure>
        )}
        <LinkTabs
          label="Goal period"
          current={view.key}
          items={views.map((v) => ({
            key: v.key,
            label: v.label,
            href: v.key === "quarter" ? "/goals" : `/goals?view=${v.key}`,
          }))}
        />
        {goals.length === 0 ? (
          <EmptyState
            icon="target"
            title={route.emptyState.title}
            nextAction={full ? route.emptyState.nextAction : "Goals assigned to you will appear here."}
          />
        ) : (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {goals.map((g) => {
              const pct = g.progress === null ? 0 : Math.min(100, Math.round(g.progress * 100));
              return (
                <Card key={g.id} className="flex flex-col gap-3">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="font-semibold">{g.title}</p>
                      <p className="text-xs text-muted-foreground">
                        {goalPeriodLabel(g.period, g.periodStart)} · {g.owner.name} ·{" "}
                        {g.metric ? `KPI: ${g.metric.label}` : "Manual"}
                      </p>
                    </div>
                    <StatusBadge tone={TONE[g.label]}>{g.label}</StatusBadge>
                  </div>
                  <div>
                    <div
                      className="relative h-2.5 rounded-full bg-muted"
                      role="meter"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={pct}
                      aria-label={`${g.title} progress`}
                    >
                      <div
                        className={cn("h-full rounded-full", FILL[g.label] ?? "bg-muted-foreground")}
                        style={{ width: `${pct}%` }}
                      />
                      {g.status === "active" && (
                        <span
                          aria-hidden="true"
                          className="absolute -top-1 h-4.5 w-0.5 bg-foreground"
                          style={{ left: `${Math.round(g.elapsed * 100)}%` }}
                          title="Time elapsed"
                        />
                      )}
                    </div>
                    <p className="mt-2 flex flex-wrap justify-between gap-2 text-sm tabular-nums">
                      <span>
                        {show(g.actual, g.unit)} of {show(g.target, g.unit)}
                      </span>
                      <span className="text-muted-foreground">
                        {g.progress === null ? "no actual yet" : `${Math.round(g.progress * 100)}%`} ·{" "}
                        {Math.round(g.elapsed * 100)}% of the period gone
                      </span>
                    </p>
                  </div>
                  {g.notes && <p className="text-sm whitespace-pre-line text-muted-foreground">{g.notes}</p>}
                  {full && g.status === "active" && (
                    <Disclosure title="Edit" icon="chevron">
                      <GoalEditForm
                        users={users}
                        goal={{
                          id: g.id,
                          version: g.version,
                          title: g.title,
                          target: g.target.toString(),
                          ownerId: g.ownerId,
                          notes: g.notes ?? "",
                          manual: !g.metricKey,
                          actual: g.actual?.toString() ?? "",
                        }}
                      />
                    </Disclosure>
                  )}
                </Card>
              );
            })}
          </div>
        )}
      </div>
    </>
  );
}

function goalPeriodLabel(period: string, start: Date): string {
  const key = start.toISOString().slice(0, 10);
  const p = periodContaining(
    period === "month" ? "month" : period === "quarter" ? "quarter" : "year",
    new Date(`${key}T12:00:00+05:30`),
  );
  return p.label;
}
