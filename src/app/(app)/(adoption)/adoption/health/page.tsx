import type { Metadata } from "next";
import Link from "next/link";
import { getRoute } from "@/config/modules";
import { requirePage } from "@/server/auth/next";
import { healthPage } from "@/server/services/adoption";
import { PageHeader } from "@/components/shared/page-header";
import { Disclosure } from "@/components/shared/disclosure";
import { Card, CardHeader } from "@/components/ui/card";
import { StatusBadge } from "@/components/ui/status";
import { TIME_ZONE } from "@/config/brand";
import { formatDateTime } from "@/lib/dates";
import { toDateKey } from "@/lib/workdays";
import { RestoreTestForm, TargetsForm } from "../forms";

export const metadata: Metadata = { title: getRoute("adoption.health").route.label };

function show(v: string | null, unit: string) {
  return v === null ? "—" : unit === "pct" ? `${v}%` : v;
}

/** Ch.10 system-health KPIs, reviewed monthly; targets are editable ("calibrate after the first 90 days"). */
export default async function HealthPage() {
  const actor = await requirePage("app", "adoption.health");
  const h = await healthPage(actor);
  const { route } = getRoute("adoption.health");
  const trend = h.health.trend;
  const max = Math.max(1, ...trend.map((t) => t.value ?? 0));
  const today = toDateKey(new Date(), TIME_ZONE);

  return (
    <>
      <PageHeader eyebrow="Adoption · Ch.10" title={route.label} description={route.purpose} icon="activity" />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {h.health.rows.map((r) => {
            const q = h.quarter.rows.find((x) => x.key === r.key);
            return (
              <Link
                key={r.key}
                href={`/dashboards/drill?kpi=${r.key}&period=${h.health.period.key}`}
                className="flex flex-col gap-1 rounded-lg border border-border bg-card p-4 text-card-foreground hover:bg-muted"
              >
                <span className="text-xs text-muted-foreground">{r.label}</span>
                <span className="text-2xl font-semibold tabular-nums">{show(r.value, r.unit)}</span>
                <span className="text-xs text-muted-foreground">
                  Goal {r.direction === "up" ? "≥" : "≤"} {r.target}
                  {r.unit === "pct" ? "%" : ""} · quarter {show(q?.value ?? null, r.unit)}
                </span>
                <StatusBadge tone={r.ok === null ? "neutral" : r.ok ? "success" : "danger"}>
                  {r.ok === null ? "No data yet" : r.ok ? "On target" : "Off target"}
                </StatusBadge>
              </Link>
            );
          })}
        </div>

        <Card>
          <CardHeader
            title="Overdue tasks older than 7 days — 12 weeks"
            description="Trending to 0. Weekly snapshots from the nightly KPI job."
          />
          <figure>
            <div
              className="flex h-24 items-end gap-1"
              role="img"
              aria-label={`Weekly values: ${trend.map((t) => `${t.period} ${t.value ?? "no data"}`).join(", ")}`}
            >
              {trend.map((t) => (
                <div
                  key={t.period}
                  className="flex flex-1 flex-col items-center justify-end gap-1"
                  title={`${t.period}: ${t.value ?? "no data"}`}
                >
                  <span className="text-[10px] text-muted-foreground tabular-nums">{t.value ?? ""}</span>
                  <span
                    className={
                      t.value === null
                        ? "h-px w-full max-w-6 bg-border"
                        : "w-full max-w-6 rounded-t-[4px] bg-chart-pipeline"
                    }
                    style={t.value === null ? undefined : { height: `${Math.max(4, (t.value / max) * 64)}px` }}
                  />
                </div>
              ))}
            </div>
            <figcaption className="mt-1 flex justify-between text-[10px] text-muted-foreground">
              <span>{trend[0]?.period}</span>
              <span>{trend[trend.length - 1]?.period}</span>
            </figcaption>
          </figure>
        </Card>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader
              title="Restore tests"
              description="Every six months a backup is restored and checked (AUT-16)"
            />
            {h.tests.length === 0 ? (
              <p className="text-sm text-muted-foreground">No restore test recorded yet.</p>
            ) : (
              <ul className="flex flex-col gap-2 text-sm">
                {h.tests.map((t) => (
                  <li key={t.id} className="flex flex-wrap justify-between gap-2">
                    <span>
                      {formatDateTime(t.testedAt)} — {t.notes}
                    </span>
                    <StatusBadge tone={t.result === "pass" ? "success" : "danger"}>{t.result}</StatusBadge>
                  </li>
                ))}
              </ul>
            )}
            {actor.isAdmin && (
              <Disclosure title="Record a restore test" icon="plus" className="mt-3">
                <RestoreTestForm today={today} />
              </Disclosure>
            )}
          </Card>
          <Card>
            <CardHeader title="Backups" description="Nightly database backups (run by the deployment, logged here)" />
            {h.backups.length === 0 ? (
              <p className="text-sm text-muted-foreground">No backup runs logged by the deployment yet.</p>
            ) : (
              <ul className="flex flex-col gap-1 text-sm">
                {h.backups.map((b) => (
                  <li key={b.id} className="flex justify-between gap-2">
                    <span>
                      {formatDateTime(b.startedAt)} · {b.location}
                    </span>
                    <StatusBadge tone={b.status === "ok" ? "success" : b.status === "failed" ? "danger" : "info"}>
                      {b.status}
                    </StatusBadge>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        {actor.isOwner && (
          <Disclosure title="Calibrate the targets" icon="chevron">
            <TargetsForm targets={h.targets} />
          </Disclosure>
        )}
      </div>
    </>
  );
}
