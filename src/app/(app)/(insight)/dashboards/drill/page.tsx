import type { Metadata } from "next";
import Link from "next/link";
import { forbidden, notFound } from "next/navigation";
import { requirePage } from "@/server/auth/next";
import { ForbiddenError, ValidationError } from "@/server/errors";
import { drillDown } from "@/server/services/dashboards";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState } from "@/components/shared/empty-state";
import { Card, TableWrap, td, th } from "@/components/ui/card";
import { StatusBadge } from "@/components/ui/status";
import { formatMoney } from "@/lib/money";

export const metadata: Metadata = { title: "KPI detail" };

/** DSH-S3: the records behind one number — they add up to what the tile shows. */
export default async function DrillPage({
  searchParams,
}: {
  searchParams: Promise<{ kpi?: string; period?: string }>;
}) {
  const actor = await requirePage("app", "dashboards.drill");
  const sp = await searchParams;
  let data;
  try {
    data = await drillDown(actor, sp.kpi ?? "", sp.period);
  } catch (e) {
    if (e instanceof ForbiddenError) forbidden();
    // An unknown KPI or period is a missing page, not a server error.
    if (e instanceof ValidationError) notFound();
    throw e;
  }
  const { kpi, period, rows, value } = data;
  const fmt = (v: string | null) =>
    v === null ? "—" : kpi.unit === "lkr" ? formatMoney(v) : kpi.unit === "pct" ? `${v}%` : v;
  const domain = kpi.domain === "health" ? null : kpi.domain;
  return (
    <>
      <PageHeader eyebrow={`KPI · ${period.label}`} title={kpi.label} description={kpi.formula} icon="bar-chart" />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        <Link
          href={
            domain
              ? `/dashboards?d=${domain === "operations" ? "operations" : domain}&period=${period.key}`
              : "/adoption/health"
          }
          className="text-sm text-muted-foreground hover:text-foreground"
        >
          ← Back
        </Link>
        <p className="text-2xl font-semibold tabular-nums">{fmt(value)}</p>
        {rows.length === 0 ? (
          <EmptyState
            icon="bar-chart"
            title="Nothing behind this number for the period."
            nextAction="Pick another period on the dashboard."
          />
        ) : (
          <Card>
            <TableWrap label={`Records behind ${kpi.label}`}>
              <thead>
                <tr>
                  <th className={th}>Record</th>
                  <th className={th}>Detail</th>
                  {kpi.unit === "lkr" && <th className={th}>LKR</th>}
                  {kpi.unit === "pct" && <th className={th}>Counts</th>}
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i}>
                    <td className={td}>
                      {r.href ? (
                        <Link href={r.href} className="hover:underline">
                          {r.label}
                        </Link>
                      ) : (
                        r.label
                      )}
                    </td>
                    <td className={`${td} text-muted-foreground`}>{r.detail ?? ""}</td>
                    {kpi.unit === "lkr" && <td className={`${td} tabular-nums`}>{formatMoney(r.amount ?? "0")}</td>}
                    {kpi.unit === "pct" && (
                      <td className={td}>
                        <StatusBadge tone={r.included ? "success" : "danger"}>{r.included ? "Yes" : "No"}</StatusBadge>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </TableWrap>
            <p className="mt-3 text-sm text-muted-foreground">
              {rows.length} record{rows.length === 1 ? "" : "s"}
              {kpi.unit === "lkr" ? ` · total ${fmt(data.total)}` : ""}
              {kpi.unit === "pct" ? ` · ${rows.filter((r) => r.included).length} of ${rows.length} count` : ""}
            </p>
          </Card>
        )}
      </div>
    </>
  );
}
