import type { Metadata } from "next";
import Link from "next/link";
import { getRoute } from "@/config/modules";
import { requirePage } from "@/server/auth/next";
import { listOpportunities, pipelineValue } from "@/server/services/crm/pipeline";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState } from "@/components/shared/empty-state";
import { LinkTabs } from "@/components/shared/link-tabs";
import { Card, TableWrap, td, th } from "@/components/ui/card";
import { Field, Input } from "@/components/ui/form";
import { Button } from "@/components/ui/button";
import { StatusBadge, dueTone } from "@/components/ui/status";
import { Badge } from "@/components/ui/badge";
import { stageLabel } from "@/lib/crm";
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/money";

export const metadata: Metadata = { title: getRoute("crm.opportunities").route.label };

export default async function OpportunitiesPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; view?: string }>;
}) {
  const actor = await requirePage("app", "crm.opportunities");
  const sp = await searchParams;
  const includeClosed = sp.view === "all";
  const rows = await listOpportunities(actor, { q: sp.q, includeClosed });
  const full = actor.access.crm === "full";
  const value = pipelineValue(rows);
  const { route } = getRoute("crm.opportunities");
  return (
    <>
      <PageHeader eyebrow="CRM · Ch.03" title={route.label} description={route.purpose} icon="briefcase" accent="crm" />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        {full && (
          <LinkTabs
            label="Project views"
            current={includeClosed ? "all" : "open"}
            items={[
              { key: "open", label: "Open", href: "/crm/opportunities" },
              { key: "all", label: "Including won / lost", href: "/crm/opportunities?view=all" },
            ]}
          />
        )}
        <form method="get" className="flex flex-wrap items-end gap-3" aria-label="Search projects">
          {includeClosed && <input type="hidden" name="view" value="all" />}
          <Field label="Search" htmlFor="q" className="min-w-56 flex-1">
            <Input id="q" name="q" defaultValue={sp.q} placeholder="Company, title or OPP number" />
          </Field>
          <Button type="submit" variant="outline">
            Search
          </Button>
        </form>
        {full && rows.length > 0 && (
          <p className="text-sm text-muted-foreground">
            Open pipeline {formatMoney(value.unweighted)} · weighted {formatMoney(value.weighted)} (LKR equivalents)
          </p>
        )}
        {rows.length === 0 ? (
          <EmptyState icon="briefcase" title={route.emptyState.title} nextAction={route.emptyState.nextAction} />
        ) : (
          <Card>
            <TableWrap label="Projects">
              <thead>
                <tr>
                  <th className={th}>Project</th>
                  <th className={th}>Stage</th>
                  <th className={th}>Value</th>
                  <th className={th}>Owner</th>
                  <th className={th}>Next action</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((o) => (
                  <tr key={o.id}>
                    <td className={td}>
                      <Link href={`/crm/opportunities/${o.id}`} className="font-medium hover:underline">
                        {o.company.name}
                      </Link>
                      <span className="block text-xs text-muted-foreground">
                        {o.number} · {o.title}
                      </span>
                      {o.type !== "new_business" && <Badge variant="outline">{o.type.replace("_", " ")}</Badge>}
                    </td>
                    <td className={td}>{stageLabel(o.stage)}</td>
                    <td className={`${td} whitespace-nowrap tabular-nums`}>
                      {o.potentialValue ? formatMoney(o.potentialValue, o.currency) : "—"}
                      {o.currency !== "LKR" && o.baseValue && (
                        <span className="block text-xs text-muted-foreground">{formatMoney(o.baseValue)}</span>
                      )}
                    </td>
                    <td className={td}>{o.owner.name}</td>
                    <td className={td}>
                      {o.nextAction ?? <StatusBadge tone="danger">Missing next action</StatusBadge>}
                      {o.nextActionDueAt && (
                        <span className="mt-1 block">
                          <StatusBadge tone={dueTone(o.nextActionDueAt)}>{formatDate(o.nextActionDueAt)}</StatusBadge>
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </TableWrap>
          </Card>
        )}
      </div>
    </>
  );
}
