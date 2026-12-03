import type { Metadata } from "next";
import { getRoute } from "@/config/modules";
import { requirePage } from "@/server/auth/next";
import { listSops } from "@/server/services/documents";
import { activeUserOptions } from "@/server/services/users";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState } from "@/components/shared/empty-state";
import { Disclosure } from "@/components/shared/disclosure";
import { Card } from "@/components/ui/card";
import { Field, Select, Textarea } from "@/components/ui/form";
import { StatusBadge, dueTone } from "@/components/ui/status";
import { formatDate } from "@/lib/dates";
import { SopForm, SopStep } from "../forms";

export const metadata: Metadata = { title: getRoute("docs.sops").route.label };

export default async function SopsPage({ searchParams }: { searchParams: Promise<{ focus?: string }> }) {
  const actor = await requirePage("app", "docs.sops");
  const sp = await searchParams;
  const full = actor.access.docs === "full";
  const [sops, users] = await Promise.all([listSops(actor), full ? activeUserOptions(actor) : Promise.resolve([])]);
  const { route } = getRoute("docs.sops");
  return (
    <>
      <PageHeader
        eyebrow="Documents · Ch.08"
        title={route.label}
        description={route.purpose}
        icon="book-open"
        accent="brand"
      />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        {full && (
          <Disclosure title="Write an SOP" icon="plus">
            <SopForm users={users} me={actor.userId} />
          </Disclosure>
        )}
        {sops.length === 0 ? (
          <EmptyState icon="book-open" title={route.emptyState.title} nextAction={route.emptyState.nextAction} />
        ) : (
          sops.map((s) => (
            <Card key={s.id} id={s.id} className={sp.focus === s.id ? "ring-2 ring-ring" : undefined}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="font-semibold">
                    {s.title} <span className="text-xs font-normal text-muted-foreground">v{s.revision}</span>
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {s.owner.name}
                    {s.linkedProcessKey ? ` · ${s.linkedProcessKey}` : ""} · read by {s.readers}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge tone={s.status === "published" ? "success" : "neutral"}>{s.status}</StatusBadge>
                  <StatusBadge tone={dueTone(s.reviewDueAt)}>Review {formatDate(s.reviewDueAt, "UTC")}</StatusBadge>
                </div>
              </div>
              {s.content && <p className="mt-3 text-sm whitespace-pre-line">{s.content}</p>}
              {s.url && (
                <a href={s.url} className="mt-2 inline-block text-sm underline" target="_blank" rel="noreferrer">
                  Open the SOP document
                </a>
              )}
              <div className="mt-3 flex flex-wrap gap-2">
                {s.status === "published" && !s.readByMe && (
                  <SopStep step="ack" id={s.id} label="I have read this version" variant="primary" />
                )}
                {s.status === "published" && s.readByMe && (
                  <StatusBadge tone="success">You read v{s.revision}</StatusBadge>
                )}
                {full && s.status === "draft" && <SopStep step="publish" id={s.id} label="Publish" />}
                {full && s.status === "published" && <SopStep step="retire" id={s.id} label="Retire" variant="ghost" />}
              </div>
              {full && s.status !== "retired" && (
                <Disclosure title="New version" icon="chevron" className="mt-3">
                  <SopStep step="revise" id={s.id} label="Save the new version" version={s.version}>
                    <Field label="Kind of change" htmlFor={`kind-${s.id}`}>
                      <Select id={`kind-${s.id}`} name="kind" defaultValue="minor">
                        <option value="minor">Minor (v{s.revision} → next .x)</option>
                        <option value="major">Major (new number)</option>
                      </Select>
                    </Field>
                    <Field label="Steps" htmlFor={`content-${s.id}`}>
                      <Textarea
                        id={`content-${s.id}`}
                        name="content"
                        defaultValue={s.content ?? ""}
                        className="min-h-32"
                      />
                    </Field>
                  </SopStep>
                </Disclosure>
              )}
            </Card>
          ))
        )}
      </div>
    </>
  );
}
