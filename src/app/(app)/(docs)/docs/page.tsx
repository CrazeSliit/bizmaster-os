import type { Metadata } from "next";
import Link from "next/link";
import { getRoute } from "@/config/modules";
import { requirePage } from "@/server/auth/next";
import { DOC_TYPES, folderMap, listDocuments } from "@/server/services/documents";
import { activeUserOptions } from "@/server/services/users";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState } from "@/components/shared/empty-state";
import { Disclosure } from "@/components/shared/disclosure";
import { Card, CardHeader, TableWrap, td, th } from "@/components/ui/card";
import { Field, Input, Select } from "@/components/ui/form";
import { Button } from "@/components/ui/button";
import { Callout, StatusBadge } from "@/components/ui/status";
import { formatDate } from "@/lib/dates";
import { DocsStep, DocumentForm, FolderOwnerForm } from "./forms";

export const metadata: Metadata = { title: getRoute("docs.home").route.label };

export default async function DocsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; category?: string; type?: string; from?: string; to?: string; flagged?: string }>;
}) {
  const actor = await requirePage("app", "docs.home");
  const sp = await searchParams;
  const category = sp.category ? Number(sp.category) : undefined;
  const [map, rows, users] = await Promise.all([
    folderMap(actor),
    listDocuments(actor, { q: sp.q, category, docType: sp.type, from: sp.from, to: sp.to }),
    activeUserOptions(actor),
  ]);
  const shown = sp.flagged ? rows.filter((r) => !r.namingCompliant) : rows;
  const manage = actor.access.docs === "full";
  const { route } = getRoute("docs.home");
  const folderName = (n: number) => map.folders.find((f) => f.n === n)?.name ?? `Folder ${n}`;

  return (
    <>
      <PageHeader
        eyebrow="Documents · Ch.08"
        title={route.label}
        description={route.purpose}
        icon="folder-open"
        accent="brand"
      />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        {!map.driveConnected && (
          <Callout tone="info" title="Google Drive is not connected">
            Folders and uploads are kept and queued ({map.queued} waiting) — they sync to the shared drive once a
            service account is configured (GOOGLE_SERVICE_ACCOUNT_JSON, GOOGLE_SHARED_DRIVE_ID). Nothing is lost.
          </Callout>
        )}
        {map.flagged > 0 && (
          <Callout tone="warning">
            {map.flagged} file name(s) break the convention —{" "}
            <Link href="/docs?flagged=1" className="underline">
              see them
            </Link>
            .
          </Callout>
        )}
        <Card>
          <CardHeader
            title="Add a document"
            description="The app keeps the link and the metadata; the file lives in Drive (P-1). Names must follow YYYY-MM-DD_Client_DocType_v1.0 — never “final_final2” (DOC-02)."
          />
          <DocumentForm folders={map.folders.map((f) => ({ n: f.n, name: f.name }))} docTypes={DOC_TYPES} />
        </Card>

        <form method="get" className="flex flex-wrap items-end gap-3" aria-label="Search documents">
          <Field label="Search" htmlFor="q" className="min-w-48 flex-1">
            <Input id="q" name="q" defaultValue={sp.q} placeholder="Title or client" />
          </Field>
          <Field label="Folder" htmlFor="category">
            <Select id="category" name="category" defaultValue={sp.category ?? ""}>
              <option value="">All I can open</option>
              {map.folders.map((f) => (
                <option key={f.n} value={f.n}>
                  {f.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Type" htmlFor="type">
            <Select id="type" name="type" defaultValue={sp.type ?? ""}>
              <option value="">Any</option>
              {DOC_TYPES.map((t) => (
                <option key={t}>{t}</option>
              ))}
            </Select>
          </Field>
          <Field label="From" htmlFor="from">
            <Input id="from" name="from" type="date" defaultValue={sp.from} />
          </Field>
          <Field label="To" htmlFor="to">
            <Input id="to" name="to" type="date" defaultValue={sp.to} />
          </Field>
          <Button type="submit" variant="outline">
            Search
          </Button>
        </form>

        {shown.length === 0 ? (
          <EmptyState icon="folder-open" title={route.emptyState.title} nextAction={route.emptyState.nextAction} />
        ) : (
          <Card>
            <TableWrap label="Documents">
              <thead>
                <tr>
                  <th className={th}>Document</th>
                  <th className={th}>Folder</th>
                  <th className={th}>Owner</th>
                  <th className={th}>Added</th>
                  <th className={th}>Drive</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((d) => (
                  <tr key={d.id}>
                    <td className={td}>
                      {d.fileId ? (
                        <a href={`/api/files/${d.fileId}`} className="font-medium hover:underline">
                          {d.title}
                        </a>
                      ) : d.url ? (
                        <a href={d.url} className="font-medium hover:underline" target="_blank" rel="noreferrer">
                          {d.title}
                        </a>
                      ) : (
                        d.title
                      )}
                      <span className="block text-xs text-muted-foreground">
                        {d.docType}
                        {d.linkedEntityType ? ` · ${d.linkedEntityType}` : ""}
                      </span>
                      {!d.namingCompliant && <StatusBadge tone="warning">Rename</StatusBadge>}
                    </td>
                    <td className={td}>{folderName(d.category)}</td>
                    <td className={td}>{d.owner.name}</td>
                    <td className={`${td} whitespace-nowrap`}>{formatDate(d.createdAt)}</td>
                    <td className={td}>
                      <StatusBadge
                        tone={d.syncStatus === "failed" ? "danger" : d.syncStatus === "queued" ? "info" : "success"}
                      >
                        {d.syncStatus === "queued" ? "Syncing to Drive" : d.syncStatus}
                      </StatusBadge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </TableWrap>
          </Card>
        )}

        <Disclosure
          title="Shared drive structure and folder owners (DOC-01, DOC-03)"
          icon="chevron"
          defaultOpen={!map.provisioned}
        >
          {manage && (
            <div className="mb-4">
              <DocsStep
                step="provision"
                label={map.provisioned ? "Re-check the structure" : "Provision the folder structure"}
                variant="primary"
              />
              <p className="mt-2 text-xs text-muted-foreground">
                Safe to press again — only missing folders are added. One owner per folder; share with role groups, not
                individuals.
              </p>
            </div>
          )}
          <ul className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {map.folders.map((f) => (
              <li key={f.n} className="rounded-xl border border-border p-3 text-sm">
                <p className="font-medium">{f.name}</p>
                <p className="text-xs text-muted-foreground">{f.subfolders.join(" · ")}</p>
                <p className="mt-1 text-xs">
                  {f.status
                    ? `Status: ${f.status === "queued" ? "waiting for Drive" : f.status}`
                    : "Not provisioned yet"}
                </p>
                {manage && map.provisioned ? (
                  <FolderOwnerForm folderKey={f.name} ownerId={f.owner?.id ?? ""} users={users} />
                ) : (
                  <p className="mt-1 text-xs text-muted-foreground">Owner: {f.owner?.name ?? "—"}</p>
                )}
              </li>
            ))}
          </ul>
        </Disclosure>
      </div>
    </>
  );
}
