import type { Metadata } from "next";
import { getRoute } from "@/config/modules";
import { requirePage } from "@/server/auth/next";
import { RANKING_VIEWS, salesRanking, type RankingView } from "@/server/services/ranking";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState } from "@/components/shared/empty-state";
import { Icon } from "@/components/shared/icon";
import { LinkTabs } from "@/components/shared/link-tabs";
import { Card, CardHeader, td, th } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { formatMoney } from "@/lib/money";

export const metadata: Metadata = { title: getRoute("command.ranking").route.label };

const LABELS: Record<RankingView, string> = {
  month: "This month",
  quarter: "This quarter",
  year: "This year",
  all: "All time",
};

/** E-75: open to everyone who is signed in — names, successes and value only. */
export default async function RankingPage({ searchParams }: { searchParams: Promise<{ view?: string }> }) {
  const actor = await requirePage("app", "command.ranking");
  const sp = await searchParams;
  const view = RANKING_VIEWS.find((v) => v === sp.view) ?? "month";
  const { period, rows } = await salesRanking(actor, view);
  const { route } = getRoute("command.ranking");

  return (
    <>
      <PageHeader
        eyebrow="Command Centre"
        title={route.label}
        description={route.purpose}
        icon="trophy"
        accent="management"
      />
      <div className="mx-auto flex max-w-4xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        <LinkTabs
          label="Ranking period"
          current={view}
          items={RANKING_VIEWS.map((v) => ({
            key: v,
            label: LABELS[v],
            href: v === "month" ? "/ranking" : `/ranking?view=${v}`,
          }))}
        />
        {rows.length === 0 ? (
          <EmptyState icon="trophy" title={route.emptyState.title} nextAction={route.emptyState.nextAction} />
        ) : (
          <Card>
            <CardHeader
              title={period?.label ?? LABELS.all}
              description="A success is a won deal whose advance the client has paid. It counts on the day the advance came in. Most successes first, then the higher sales value."
            />
            {/* No minimum width, unlike TableWrap: on a phone the value moves under the name so nothing is off-screen. */}
            <table className="w-full border-collapse text-sm" aria-label="Sales ranking">
              <thead>
                <tr>
                  <th className={cn(th, "w-16 sm:w-20")}>Rank</th>
                  <th className={th}>Salesperson</th>
                  <th className={cn(th, "text-right")}>Successes</th>
                  <th className={cn(th, "hidden text-right sm:table-cell")}>Sales value</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i} className={cn(r.isYou && "bg-accent-soft")}>
                    <td className={cn(td, "font-semibold tabular-nums")}>
                      <span className="inline-flex items-center gap-2">
                        {r.rank ?? "—"}
                        {r.rank === 1 && <Icon name="trophy" className="size-4" />}
                      </span>
                    </td>
                    <td className={td}>
                      <span className="inline-flex flex-wrap items-center gap-2 font-medium">
                        {r.name}
                        {r.isYou && <Badge>You</Badge>}
                      </span>
                      <span className="block text-xs text-muted-foreground tabular-nums sm:hidden">
                        {formatMoney(r.value)}
                      </span>
                    </td>
                    <td className={cn(td, "text-right tabular-nums")}>{r.successes}</td>
                    <td className={cn(td, "hidden text-right tabular-nums sm:table-cell")}>{formatMoney(r.value)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        )}
      </div>
    </>
  );
}
