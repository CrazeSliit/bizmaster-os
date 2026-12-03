import type { Metadata } from "next";
import Link from "next/link";
import { getRoute } from "@/config/modules";
import { requirePage } from "@/server/auth/next";
import { listClients } from "@/server/services/ops/clients";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState } from "@/components/shared/empty-state";
import { LinkTabs } from "@/components/shared/link-tabs";
import { Card, TableWrap, td, th } from "@/components/ui/card";
import { Field, Input } from "@/components/ui/form";
import { Button } from "@/components/ui/button";
import { StatusBadge, type Tone } from "@/components/ui/status";
import { formatDate } from "@/lib/dates";

export const metadata: Metadata = { title: getRoute("ops.clients").route.label };

const STATUS: Record<string, { label: string; tone: Tone }> = {
  onboarding: { label: "Onboarding", tone: "info" },
  active: { label: "Active", tone: "success" },
  at_risk: { label: "At risk", tone: "danger" },
  churned: { label: "Churned", tone: "neutral" },
};

export default async function ClientsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; q?: string }>;
}) {
  const actor = await requirePage("app", "ops.clients");
  const sp = await searchParams;
  const rows = await listClients(actor, { status: sp.status, q: sp.q });
  const { route } = getRoute("ops.clients");
  const current = sp.status && STATUS[sp.status] ? sp.status : "all";
  return (
    <>
      <PageHeader
        eyebrow="Operations · Ch.04"
        title={route.label}
        description={route.purpose}
        icon="users"
        accent="operations"
      />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        <LinkTabs
          label="Client status"
          current={current}
          items={[
            { key: "all", label: "All", href: "/ops/clients" },
            ...Object.entries(STATUS).map(([k, v]) => ({ key: k, label: v.label, href: `/ops/clients?status=${k}` })),
          ]}
        />
        <form method="get" className="flex flex-wrap items-end gap-3" aria-label="Search clients">
          {current !== "all" && <input type="hidden" name="status" value={current} />}
          <Field label="Search" htmlFor="q" className="min-w-56 flex-1">
            <Input id="q" name="q" defaultValue={sp.q} placeholder="Client name" />
          </Field>
          <Button type="submit" variant="outline">
            Search
          </Button>
        </form>
        {rows.length === 0 ? (
          <EmptyState icon="users" title={route.emptyState.title} nextAction={route.emptyState.nextAction} />
        ) : (
          <Card>
            <TableWrap label="Clients">
              <thead>
                <tr>
                  <th className={th}>Client</th>
                  <th className={th}>Status</th>
                  <th className={th}>Health</th>
                  <th className={th}>Open work</th>
                  <th className={th}>Next health check</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((c) => (
                  <tr key={c.id}>
                    <td className={td}>
                      <Link href={`/ops/clients/${c.id}`} className="font-medium hover:underline">
                        {c.company.name}
                      </Link>
                      <span className="block text-xs text-muted-foreground">{c.accountManager.name}</span>
                    </td>
                    <td className={td}>
                      <StatusBadge tone={STATUS[c.status].tone}>{STATUS[c.status].label}</StatusBadge>
                    </td>
                    <td className={`${td} tabular-nums`}>{c.healthScore ? `${c.healthScore.toString()} / 5` : "—"}</td>
                    <td className={td}>
                      {c.projects.length} project{c.projects.length === 1 ? "" : "s"} · {c.tickets.length} ticket
                      {c.tickets.length === 1 ? "" : "s"}
                    </td>
                    <td className={td}>{c.healthChecks[0] ? formatDate(c.healthChecks[0].dueAt, "UTC") : "—"}</td>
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
