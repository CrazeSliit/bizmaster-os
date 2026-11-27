import type { Metadata } from "next";
import Link from "next/link";
import { getRoute } from "@/config/modules";
import { requirePage } from "@/server/auth/next";
import { listAudit, auditFilterSchema } from "@/server/services/audit-query";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState } from "@/components/shared/empty-state";
import { Card, TableWrap, td, th } from "@/components/ui/card";
import { Field, Input, Select } from "@/components/ui/form";
import { Button, buttonVariants } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status";
import { formatDateTime } from "@/lib/dates";
import { ExportAuditForm } from "./export-form";

export const metadata: Metadata = { title: getRoute("admin.audit").route.label };

type Search = Record<string, string | undefined>;

export default async function AuditPage({ searchParams }: { searchParams: Promise<Search> }) {
  const actor = await requirePage("app", "admin.audit");
  const raw = await searchParams;
  const parsed = auditFilterSchema.safeParse(raw);
  const filter = parsed.success ? parsed.data : { page: 1 };
  const result = await listAudit(actor, filter);
  const { route } = getRoute("admin.audit");
  const pages = Math.max(1, Math.ceil(result.total / result.pageSize));
  const qs = (page: number) => {
    const p = new URLSearchParams(
      Object.entries({ ...raw, page: String(page) }).filter(([, v]) => v) as [string, string][],
    );
    return `/admin/audit?${p.toString()}`;
  };

  return (
    <>
      <PageHeader eyebrow="Admin · Ch.11" title={route.label} description={route.purpose} icon="scroll-text" />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        <Card>
          <form
            method="get"
            className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5"
            aria-label="Filter the audit log"
          >
            <Field label="Action or record ID" htmlFor="q">
              <Input id="q" name="q" defaultValue={raw.q} placeholder="approval, auth.login …" />
            </Field>
            <Field label="Record type" htmlFor="entityType">
              <Select id="entityType" name="entityType" defaultValue={raw.entityType ?? ""}>
                <option value="">All</option>
                {result.entityTypes.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Outcome" htmlFor="outcome">
              <Select id="outcome" name="outcome" defaultValue={raw.outcome ?? ""}>
                <option value="">All</option>
                <option value="success">Success</option>
                <option value="denied">Denied</option>
              </Select>
            </Field>
            <Field label="From" htmlFor="from">
              <Input id="from" name="from" type="date" defaultValue={raw.from} />
            </Field>
            <Field label="To" htmlFor="to">
              <Input id="to" name="to" type="date" defaultValue={raw.to} />
            </Field>
            <div className="flex flex-wrap gap-2 sm:col-span-2 lg:col-span-5">
              <Button type="submit">Filter</Button>
              <Link href="/admin/audit" className={buttonVariants({ variant: "ghost" })}>
                Clear
              </Link>
            </div>
          </form>
          {!actor.isOwner && (
            <p className="mt-3 text-xs text-muted-foreground">HR and payroll entries are visible to the Owner only.</p>
          )}
        </Card>

        {result.rows.length === 0 ? (
          <EmptyState icon="scroll-text" title={route.emptyState.title} nextAction={route.emptyState.nextAction} />
        ) : (
          <Card>
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-muted-foreground">
                {result.total.toLocaleString("en-US")} entr{result.total === 1 ? "y" : "ies"} · page {result.page} of{" "}
                {pages}
              </p>
              <ExportAuditForm
                filter={{ q: raw.q, entityType: raw.entityType, outcome: raw.outcome, from: raw.from, to: raw.to }}
              />
            </div>
            <TableWrap label="Audit entries">
              <thead>
                <tr>
                  <th className={th}>When</th>
                  <th className={th}>Who</th>
                  <th className={th}>Action</th>
                  <th className={th}>Record</th>
                  <th className={th}>Outcome</th>
                  <th className={th}>Details</th>
                </tr>
              </thead>
              <tbody>
                {result.rows.map((r) => (
                  <tr key={r.id}>
                    <td className={`${td} whitespace-nowrap`}>{formatDateTime(r.at)}</td>
                    <td className={td}>
                      {r.actorName}
                      {r.ip && <span className="block text-xs text-muted-foreground">{r.ip}</span>}
                    </td>
                    <td className={`${td} font-mono text-xs`}>{r.action}</td>
                    <td className={td}>
                      {r.entityType}
                      {r.entityId && (
                        <span className="block font-mono text-xs break-all text-muted-foreground">{r.entityId}</span>
                      )}
                    </td>
                    <td className={td}>
                      <StatusBadge tone={r.outcome === "denied" ? "danger" : "success"}>{r.outcome}</StatusBadge>
                    </td>
                    <td className={td}>
                      {r.diff ? (
                        <details>
                          <summary className="cursor-pointer text-xs text-muted-foreground">Show</summary>
                          <pre className="mt-2 max-w-md overflow-x-auto rounded-lg bg-muted p-2 text-xs whitespace-pre-wrap">
                            {JSON.stringify(r.diff, null, 2)}
                          </pre>
                        </details>
                      ) : (
                        "—"
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </TableWrap>
            {pages > 1 && (
              <nav aria-label="Pages" className="mt-4 flex gap-2">
                {result.page > 1 && (
                  <Link href={qs(result.page - 1)} className={buttonVariants({ variant: "outline", size: "sm" })}>
                    Previous
                  </Link>
                )}
                {result.page < pages && (
                  <Link href={qs(result.page + 1)} className={buttonVariants({ variant: "outline", size: "sm" })}>
                    Next
                  </Link>
                )}
              </nav>
            )}
          </Card>
        )}
      </div>
    </>
  );
}
