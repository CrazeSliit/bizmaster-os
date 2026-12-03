import type { Metadata } from "next";
import Link from "next/link";
import { getRoute } from "@/config/modules";
import { requirePage } from "@/server/auth/next";
import { prisma } from "@/server/db";
import { listOpportunities, pipelineValue } from "@/server/services/crm/pipeline";
import { crmOwnerOptions } from "@/server/services/users";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState } from "@/components/shared/empty-state";
import { KpiTile } from "@/components/shared/kpi-tile";
import { Field, Input, Select } from "@/components/ui/form";
import { Button, buttonVariants } from "@/components/ui/button";
import type { Tone } from "@/components/ui/status";
import { BOARD_STAGES, STAGE_LABELS, boardStage } from "@/lib/crm";
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { Kanban, type KanbanCard } from "./kanban";

export const metadata: Metadata = { title: getRoute("crm.pipeline").route.label };

/** CRM-07 timers: green (on time) / amber (due within 24 h) / red (late). */
function timer(due: Date | null | undefined, label: string, now: Date): { label: string; tone: Tone } | null {
  if (!due) return null;
  const ms = due.getTime() - now.getTime();
  if (ms < 0) return { label: `${label} overdue`, tone: "danger" };
  if (ms < 24 * 3600_000) return { label: `${label} due ${formatDate(due)}`, tone: "warning" };
  return { label: `${label} by ${formatDate(due)}`, tone: "success" };
}

type Search = { ownerId?: string; businessUnitId?: string; sourceId?: string; minValue?: string; q?: string };

export default async function PipelinePage({ searchParams }: { searchParams: Promise<Search> }) {
  const actor = await requirePage("app", "crm.pipeline");
  const sp = await searchParams;
  const full = actor.access.crm === "full";
  const [rows, users, units, sources] = await Promise.all([
    listOpportunities(actor, sp),
    crmOwnerOptions(actor),
    prisma.businessUnit.findMany({
      where: { active: true },
      select: { id: true, name: true },
      orderBy: { sortOrder: "asc" },
    }),
    prisma.leadSource.findMany({ where: { active: true }, orderBy: { sortOrder: "asc" } }),
  ]);
  const { route } = getRoute("crm.pipeline");
  const now = new Date();
  const value = pipelineValue(rows);
  const cards: KanbanCard[] = rows.map((o) => {
    const proposal = o.proposals[0];
    return {
      id: o.id,
      number: o.number,
      title: o.title,
      company: o.company.name,
      owner: o.owner.name,
      // E-79: a record saved in a stage that is off the board shows in the column it now belongs to.
      stage: boardStage(o.stage),
      version: o.version,
      value: o.potentialValue ? formatMoney(o.potentialValue, o.currency) : null,
      nextAction: o.nextAction,
      nextDue: o.nextActionDueAt ? formatDate(o.nextActionDueAt) : null,
      timer:
        o.stage === "NEW_LEAD" && o.lead && !o.lead.firstContactedAt
          ? timer(o.lead.firstContactDueAt, "First contact", now)
          : proposal?.followUpDueAt
            ? timer(proposal.followUpDueAt, "Proposal follow-up", now)
            : null,
      isClient: o.company.isClient,
    };
  });

  return (
    <>
      <PageHeader eyebrow="CRM · Ch.03" title={route.label} description={route.purpose} icon="kanban" accent="crm">
        {full && (
          <div className="flex flex-wrap gap-2">
            <Link href="/crm/leads" className={buttonVariants({ size: "sm" })}>
              Add a lead
            </Link>
          </div>
        )}
      </PageHeader>
      <div className="mx-auto flex max-w-[1400px] flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        {full ? (
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <KpiTile label="Open projects" value={rows.length} href="/crm/opportunities" accent="crm" />
            <KpiTile label="Pipeline value (LKR)" value={formatMoney(value.unweighted)} accent="crm" />
            <KpiTile
              label="Weighted value (LKR)"
              value={formatMoney(value.weighted)}
              hint="Value × stage probability"
              accent="crm"
            />
            <KpiTile
              label="Missing next action / due"
              value={rows.filter((r) => !r.nextAction || !r.nextActionDueAt).length}
              hint="Target 0 (CRM-S15)"
              alert={rows.some((r) => !r.nextAction || !r.nextActionDueAt)}
            />
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            You see won deals only (for onboarding and billing) — the open pipeline is for Sales and the Owner.
          </p>
        )}
        <form method="get" className="flex flex-wrap items-end gap-3" aria-label="Filter the pipeline">
          <Field label="Owner" htmlFor="f-owner" className="w-44">
            <Select id="f-owner" name="ownerId" defaultValue={sp.ownerId ?? ""}>
              <option value="">Everyone</option>
              {users.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Business unit" htmlFor="f-unit" className="w-48">
            <Select id="f-unit" name="businessUnitId" defaultValue={sp.businessUnitId ?? ""}>
              <option value="">All units</option>
              {units.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Source" htmlFor="f-source" className="w-40">
            <Select id="f-source" name="sourceId" defaultValue={sp.sourceId ?? ""}>
              <option value="">All sources</option>
              {sources.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Min value" htmlFor="f-min" className="w-32">
            <Input id="f-min" name="minValue" inputMode="decimal" defaultValue={sp.minValue} />
          </Field>
          <Field label="Search" htmlFor="f-q" className="min-w-40 flex-1">
            <Input id="f-q" name="q" defaultValue={sp.q} placeholder="Company, title or OPP number" />
          </Field>
          <Button type="submit" variant="outline">
            Filter
          </Button>
        </form>
        {rows.length === 0 ? (
          <EmptyState icon="kanban" title={route.emptyState.title} nextAction={route.emptyState.nextAction} />
        ) : full ? (
          <Kanban
            columns={BOARD_STAGES.map((s) => ({ stage: s, label: STAGE_LABELS[s] }))}
            cards={cards}
            canEdit={full}
          />
        ) : (
          <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {cards.map((c) => (
              <li
                key={c.id}
                className="rounded-lg border border-l-4 border-border border-l-module-crm bg-card p-4 text-sm"
              >
                <Link href={`/crm/opportunities/${c.id}`} className="font-medium hover:underline">
                  {c.company}
                </Link>
                <p className="text-xs text-muted-foreground">{c.title}</p>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}
