/**
 * Pipeline tab (guide p.14, 16A, 16I): ten stages with count and value. A stage is never stored or
 * dragged here: it is worked out from what has happened (conversation, qualification, visit, proposal,
 * deal, payment, acceptance), so it is true by construction and agrees with Performance and Sales.
 * Open work is shown as it stands now; closed sales and lost leads belong to the period.
 * The tab leads with the owner's structure (E-78): seven steps, each a set of the ten stages.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/server/db";
import { NotFoundError, ValidationError } from "@/server/errors";
import { hasArea, requireArea } from "@/server/policies/access";
import type { Actor } from "@/server/policies/actor";
import { requireTab } from "@/server/policies/command";
import {
  rangeFor,
  salesFilterOptions,
  salesPeople,
  type CommandFilters,
} from "@/server/services/command-centre/filters";
import { settledOn } from "@/server/services/command-centre/sales";
import { updateOpportunity } from "@/server/services/crm/pipeline";
import {
  PIPELINE_STEPS,
  PIPELINE_STEP_HINTS,
  PIPELINE_STEP_LABELS,
  PIPELINE_STEP_STAGES,
  TEN_STAGES,
  TEN_STAGE_EVENTS,
  TEN_STAGE_LABELS,
  pipelineStep,
  projectState,
  rupees,
  tenStage,
  type PipelineStep,
  type ReportTable,
  type TenStage,
} from "@/lib/command";
import { OPEN_STAGES, entryRequirements, type StageFacts } from "@/lib/crm";
import { dec, roundMoney, type Decimal } from "@/lib/money";
import { TIME_ZONE } from "@/config/brand";
import { toDateKey } from "@/lib/workdays";

const ISSUED = ["approved", "sent", "partly_paid", "paid", "overdue", "written_off"];
/** Issued and still waiting for the client's money. */
const UNPAID = ["approved", "sent", "partly_paid", "overdue"];
const keyOf = (d: Date) => d.toISOString().slice(0, 10);

export interface StagedOpportunity {
  id: string;
  number: string;
  version: number;
  title: string;
  companyId: string;
  company: string;
  ownerId: string;
  owner: string;
  stage: TenStage;
  /** The owner's step (E-78). */
  step: PipelineStep;
  won: boolean;
  /** LKR: the deal's value once won, the potential value before. */
  value: Decimal;
  nextAction: string | null;
  nextDue: string | null;
  createdAt: Date;
  /** When a closed sale was settled (YYYY-MM-DD). */
  settledOn: string | null;
}

/** Opportunities with their ten-stage position. Lost ones and cancelled deals have none and are left out. */
export async function stagedOpportunities(
  where: Prisma.OpportunityWhereInput,
  now: Date,
): Promise<StagedOpportunity[]> {
  const opps = await prisma.opportunity.findMany({
    where: { AND: [{ deletedAt: null, stage: { not: "LOST" } }, where] },
    orderBy: [{ createdAt: "desc" }, { number: "desc" }],
    select: {
      id: true,
      number: true,
      version: true,
      title: true,
      stage: true,
      createdAt: true,
      potentialValue: true,
      fxRate: true,
      expectedCloseDate: true,
      requirement: true,
      needKnown: true,
      needText: true,
      budgetKnown: true,
      budgetText: true,
      decisionMakerKnown: true,
      decisionMakerText: true,
      timelineKnown: true,
      timelineText: true,
      nextAction: true,
      nextActionDueAt: true,
      companyId: true,
      company: { select: { name: true } },
      ownerId: true,
      owner: { select: { name: true } },
      activities: {
        where: { OR: [{ twoWay: true }, { type: { in: ["meeting", "visit"] } }] },
        select: { type: true, twoWay: true, occurredAt: true },
      },
      proposals: { where: { sentAt: { not: null } }, select: { amount: true } },
      deal: {
        select: {
          id: true,
          cancelledAt: true,
          finalValue: true,
          fxRate: true,
          projects: { where: { deletedAt: null }, select: { stage: true, clientAcceptedAt: true } },
        },
      },
    },
  });
  const dealIds = opps.map((o) => o.deal?.id).filter((x): x is string => !!x);
  const invoices = dealIds.length
    ? await prisma.invoice.findMany({
        where: { dealId: { in: dealIds } },
        select: {
          dealId: true,
          kind: true,
          status: true,
          dueDate: true,
          allocations: {
            where: { payment: { status: { not: "bounced" } } },
            select: { payment: { select: { receivedOn: true } } },
          },
          creditNotes: { where: { status: "approved" }, select: { approvedAt: true } },
        },
      })
    : [];
  const invoicesOf = Map.groupBy(invoices, (i) => i.dealId!);
  const today = toDateKey(now, TIME_ZONE);

  return opps.flatMap((o) => {
    if (o.deal?.cancelledAt) return [];
    const inv = (o.deal && invoicesOf.get(o.deal.id)) || [];
    const hasMeeting = o.activities.some((a) => (a.type === "meeting" || a.type === "visit") && a.occurredAt <= now);
    // The same criteria the CRM checks before a deal can be won (CRM-EXIT).
    const facts: StageFacts = {
      hasTwoWayActivity: o.activities.some((a) => a.twoWay),
      needKnown: o.needKnown,
      needText: o.needText,
      budgetKnown: o.budgetKnown,
      budgetText: o.budgetText,
      decisionMakerKnown: o.decisionMakerKnown,
      decisionMakerText: o.decisionMakerText,
      timelineKnown: o.timelineKnown,
      timelineText: o.timelineText,
      hasMeeting,
      requirement: o.requirement,
      potentialValue: o.potentialValue?.toString() ?? null,
      expectedCloseDate: o.expectedCloseDate ? keyOf(o.expectedCloseDate) : null,
      hasSentProposal: o.proposals.length > 0,
    };
    const states = (o.deal?.projects ?? [])
      .map((p) => projectState(p.stage, !!p.clientAcceptedAt))
      .filter((s) => s !== null);
    const won = o.stage === "WON";
    const stage = tenStage({
      twoWay: facts.hasTwoWayActivity,
      qualified: entryRequirements("QUALIFIED", facts).length === 0,
      visitDone: hasMeeting && entryRequirements("REQUIREMENT", facts).length === 0,
      sentAmounts: o.proposals.map((p) => p.amount),
      won,
      invoices: inv.map((i) => ({ kind: i.kind, status: i.status, issued: ISSUED.includes(i.status) })),
      delivered: states.length > 0 && states.every((s) => s === "completed" || s === "servicing"),
    });
    // E-78: an instalment invoice the client should have paid by now (recurring service invoices aside).
    const paymentOverdue = inv.some(
      (i) => i.kind !== "recurring" && UNPAID.includes(i.status) && keyOf(i.dueDate) < today,
    );
    return [
      {
        id: o.id,
        number: o.number,
        version: o.version,
        title: o.title,
        companyId: o.companyId,
        company: o.company.name,
        ownerId: o.ownerId,
        owner: o.owner.name,
        stage,
        step: pipelineStep(stage, paymentOverdue),
        won,
        value: o.deal
          ? roundMoney(o.deal.finalValue.times(o.deal.fxRate))
          : roundMoney((o.potentialValue ?? dec(0)).times(o.fxRate)),
        nextAction: won ? null : o.nextAction,
        nextDue: won || !o.nextActionDueAt ? null : keyOf(o.nextActionDueAt),
        createdAt: o.createdAt,
        settledOn:
          stage === "sale_closed"
            ? (settledOn(inv.filter((i) => i.kind !== "recurring" && i.status !== "void")) ?? null)
            : null,
      },
    ];
  });
}

export async function pipeline(actor: Actor, f: CommandFilters, now: Date = new Date()) {
  const scope = await requireTab(actor, "pipeline");
  const [{ range }, people] = await Promise.all([rangeFor(f, now), salesPeople(scope, f)]);
  const [staged, lost, options] = await Promise.all([
    stagedOpportunities({ owner: people }, now),
    prisma.opportunity.findMany({
      where: { deletedAt: null, stage: "LOST", owner: people, closedAt: { gte: range.from, lt: range.to } },
      select: { reengageAt: true, potentialValue: true, fxRate: true },
    }),
    salesFilterOptions(scope),
  ]);
  const rows = staged.filter(
    (o) =>
      o.stage !== "sale_closed" || (o.settledOn !== null && o.settledOn >= range.fromKey && o.settledOn < range.toKey),
  );
  const total = (list: { value: Decimal }[]) => list.reduce((t, o) => t.plus(o.value), dec(0));
  const exit = (key: "nurture" | "lost", label: string, list: typeof lost) => ({
    key,
    label,
    count: list.length,
    value: list.reduce((t, o) => t.plus(roundMoney((o.potentialValue ?? dec(0)).times(o.fxRate))), dec(0)),
  });
  // The card filter is either one of the owner's steps or one of the ten stages.
  const selected = TEN_STAGES.find((s) => s === f.state) ?? null;
  const selectedStep = PIPELINE_STEPS.find((s) => s === f.state) ?? null;
  return {
    range,
    options,
    selected,
    selectedStep,
    /** Only people with the full CRM open an opportunity that isn't won yet (11.2). */
    canOpenAll: hasArea(scope.user, "crm", "full"),
    /** E-78: the owner's structure; each opportunity is in exactly one step. */
    steps: PIPELINE_STEPS.map((s) => {
      const list = rows.filter((o) => o.step === s);
      return {
        step: s,
        label: PIPELINE_STEP_LABELS[s],
        hint: PIPELINE_STEP_HINTS[s],
        count: list.length,
        value: total(list),
      };
    }),
    stages: TEN_STAGES.map((s) => {
      const list = rows.filter((o) => o.stage === s);
      return {
        stage: s,
        label: TEN_STAGE_LABELS[s],
        event: TEN_STAGE_EVENTS[s],
        count: list.length,
        value: total(list),
      };
    }),
    /** Side exits: lost with a date to re-engage is nurture. */
    exits: [
      exit(
        "nurture",
        "Nurture",
        lost.filter((o) => o.reengageAt),
      ),
      exit(
        "lost",
        "Lost",
        lost.filter((o) => !o.reengageAt),
      ),
    ],
    rows: selected
      ? rows.filter((o) => o.stage === selected)
      : selectedStep
        ? rows.filter((o) => o.step === selectedStep)
        : rows,
  };
}

export type Pipeline = Awaited<ReturnType<typeof pipeline>>;

export function pipelineTables(p: Pipeline): ReportTable[] {
  const sum = (list: { value: Decimal }[]) => rupees(list.reduce((t, o) => t.plus(o.value), dec(0)));
  return [
    {
      key: "structure",
      title: "Pipeline by step",
      note: "Lead → Qualified lead → Sale confirmed → Advance payment → Full payment, with a follow-up after Qualified lead and after Sale confirmed. Full payment is for the period; every other step is as it stands now.",
      columns: [
        { label: "Step" },
        { label: "Means" },
        { label: "Stages in it" },
        { label: "Count", align: "right" },
        { label: "Value (LKR)", align: "right" },
      ],
      rows: p.steps.map((s) => [
        s.label,
        s.hint,
        PIPELINE_STEP_STAGES[s.step].map((x) => TEN_STAGE_LABELS[x]).join(", "),
        String(s.count),
        rupees(s.value),
      ]),
      total: ["Total without side exits", "", "", String(p.steps.reduce((t, s) => t + s.count, 0)), sum(p.steps)],
    },
    {
      key: "stages",
      title: "Pipeline by stage",
      note: "Stages move by themselves when the event happens. Sale closed and the side exits are for the period; every other stage is as it stands now.",
      columns: [
        { label: "Stage" },
        { label: "Moves here when" },
        { label: "Count", align: "right" },
        { label: "Value (LKR)", align: "right" },
      ],
      rows: [
        ...p.stages.map((s) => [s.label, s.event, String(s.count), rupees(s.value)]),
        ...p.exits.map((e) => [
          e.label,
          e.key === "nurture" ? "Marked lost with a date to re-engage" : "Marked lost with a reason",
          String(e.count),
          rupees(e.value),
        ]),
      ],
      total: ["Total without side exits", "", String(p.stages.reduce((t, s) => t + s.count, 0)), sum(p.stages)],
    },
    {
      key: "opportunities",
      title: p.selected
        ? TEN_STAGE_LABELS[p.selected]
        : p.selectedStep
          ? PIPELINE_STEP_LABELS[p.selectedStep]
          : "All stages",
      columns: [
        { label: "ID" },
        { label: "Client" },
        { label: "Work" },
        { label: "Owner" },
        { label: "Step" },
        { label: "Stage" },
        { label: "Value (LKR)", align: "right" },
        { label: "Next action" },
        { label: "Due" },
      ],
      rows: p.rows.map((o) => [
        o.number,
        o.company,
        o.title,
        o.owner,
        PIPELINE_STEP_LABELS[o.step],
        TEN_STAGE_LABELS[o.stage],
        rupees(o.value),
        o.nextAction ?? "—",
        o.nextDue ?? "—",
      ]),
      total: [`${p.rows.length} in total`, "", "", "", "", "", sum(p.rows), "", ""],
    },
  ];
}

/** 16I "Reassign lead": people who may edit the CRM, and a team lead only inside their own teams (CRM-S14). */
export async function reassignLead(actor: Actor, input: { opportunityId: string; ownerId: string; version: number }) {
  const scope = await requireTab(actor, "pipeline");
  await requireArea(actor, "crm", "full", {
    action: "opportunity.reassign",
    entityType: "Opportunity",
    entityId: input.opportunityId,
  });
  const team = scope.teamIds ? { salesTeamId: { in: scope.teamIds } } : {};
  const opp = await prisma.opportunity.findFirst({
    where: { id: input.opportunityId, deletedAt: null, stage: { in: OPEN_STAGES }, owner: team },
    select: { id: true },
  });
  if (!opp) throw new NotFoundError("Open lead not found.");
  const to = await prisma.user.findFirst({
    where: {
      id: input.ownerId,
      status: "active",
      ...team,
      OR: [{ salesTeamId: { not: null } }, { roles: { some: { role: { key: { in: ["sales", "owner"] } } } } }],
    },
    select: { name: true },
  });
  if (!to)
    throw new ValidationError("Choose an active salesperson you may assign leads to.", { ownerId: "Check the owner" });
  await updateOpportunity(actor, opp.id, { ownerId: input.ownerId, version: input.version });
  return to.name;
}
