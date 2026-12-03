import type { Metadata } from "next";
import Link from "next/link";
import { getRoute } from "@/config/modules";
import { requirePage } from "@/server/auth/next";
import { listProposals } from "@/server/services/crm/proposals";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState } from "@/components/shared/empty-state";
import { LinkTabs } from "@/components/shared/link-tabs";
import { Card, TableWrap, td, th } from "@/components/ui/card";
import { Field, Input } from "@/components/ui/form";
import { Button } from "@/components/ui/button";
import { StatusBadge, dueTone } from "@/components/ui/status";
import { formatDate, formatDateTime } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { proposalLabel } from "@/lib/crm";
import { PROPOSAL_STATUS } from "../proposal-status";

export const metadata: Metadata = { title: getRoute("crm.proposals").route.label };

const VIEWS = [
  { key: "current", label: "Current" },
  { key: "draft", label: "Drafts" },
  { key: "sent", label: "Awaiting the client" },
  { key: "accepted", label: "Accepted" },
  { key: "expired", label: "Expired" },
] as const;

export default async function ProposalsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; view?: string }>;
}) {
  const actor = await requirePage("app", "crm.proposals");
  const sp = await searchParams;
  const view = VIEWS.find((v) => v.key === sp.view)?.key ?? "current";
  const rows = await listProposals(actor, { q: sp.q, status: view === "current" ? undefined : view });
  const { route } = getRoute("crm.proposals");
  const now = new Date();

  return (
    <>
      <PageHeader eyebrow="CRM · Ch.03" title={route.label} description={route.purpose} icon="file-text" accent="crm" />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        <LinkTabs
          label="Proposal views"
          current={view}
          items={VIEWS.map((v) => ({
            key: v.key,
            label: v.label,
            href: v.key === "current" ? "/crm/proposals" : `/crm/proposals?view=${v.key}`,
          }))}
        />
        <form method="get" className="flex flex-wrap items-end gap-3" aria-label="Search proposals">
          {view !== "current" && <input type="hidden" name="view" value={view} />}
          <Field label="Search" htmlFor="q" className="min-w-56 flex-1">
            <Input id="q" name="q" defaultValue={sp.q} placeholder="QUO number or company" />
          </Field>
          <Button type="submit" variant="outline">
            Search
          </Button>
        </form>
        {rows.length === 0 ? (
          <EmptyState icon="file-text" title={route.emptyState.title} nextAction={route.emptyState.nextAction} />
        ) : (
          <Card>
            <TableWrap label="Proposals">
              <thead>
                <tr>
                  <th className={th}>Proposal</th>
                  <th className={th}>Status</th>
                  <th className={th}>Total</th>
                  <th className={th}>Valid until</th>
                  <th className={th}>Follow-up</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((p) => (
                  <tr key={p.id}>
                    <td className={td}>
                      <Link href={`/crm/proposals/${p.id}`} className="font-medium hover:underline">
                        {p.number} · {proposalLabel(p.seq)}
                      </Link>
                      <span className="block text-xs text-muted-foreground">
                        {p.opportunity.company.name} · {p.opportunity.title} · {p.owner.name}
                      </span>
                    </td>
                    <td className={td}>
                      <StatusBadge tone={PROPOSAL_STATUS[p.status].tone}>{PROPOSAL_STATUS[p.status].label}</StatusBadge>
                    </td>
                    <td className={`${td} whitespace-nowrap tabular-nums`}>{formatMoney(p.amount, p.currency)}</td>
                    <td className={`${td} whitespace-nowrap`}>{formatDate(p.validUntil, "UTC")}</td>
                    <td className={td}>
                      {(p.status === "sent" || p.status === "viewed") && p.followUpDueAt ? (
                        <StatusBadge tone={dueTone(p.followUpDueAt, now)}>
                          {formatDateTime(p.followUpDueAt)}
                        </StatusBadge>
                      ) : (
                        "—"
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
