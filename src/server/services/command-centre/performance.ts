/**
 * Business / Sales → Performance (16B, 16C): the prospect → sale funnel per sales team and
 * per member, and what each quotation became after the sale.
 *
 * The cohort is the leads created in the period, credited to the lead's owner; every later step is
 * a fact about that same lead's opportunity, so conversion can never pass 100%. Member rows are
 * counted once and team rows are their sums, so "team = sum of members" holds by construction.
 */
import type { LeadSourceGroup } from "@prisma/client";
import { prisma } from "@/server/db";
import type { Actor } from "@/server/policies/actor";
import { requireTab } from "@/server/policies/command";
import {
  rangeFor,
  salesFilterOptions,
  salesPeople,
  type CommandFilters,
} from "@/server/services/command-centre/filters";
import {
  FUNNEL_LABELS,
  FUNNEL_STEPS,
  funnelStep,
  percent,
  projectState,
  reached,
  type FunnelStep,
  type ProjectState,
  type ReportTable,
} from "@/lib/command";

const ISSUED = ["approved", "sent", "partly_paid", "paid", "overdue", "written_off"];
const NO_TEAM = "none";

export interface Tally {
  observation: number;
  referral: number;
  contact: number;
  total: number;
  quoted: number;
  followedUp: number;
  advance: number;
  final: number;
  done: number;
  received: number;
  ongoing: number;
  completed: number;
  servicing: number;
}

const empty = (): Tally => ({
  observation: 0,
  referral: 0,
  contact: 0,
  total: 0,
  quoted: 0,
  followedUp: 0,
  advance: 0,
  final: 0,
  done: 0,
  received: 0,
  ongoing: 0,
  completed: 0,
  servicing: 0,
});

export function sumTallies(rows: Tally[]): Tally {
  const t = empty();
  for (const r of rows) for (const k of Object.keys(t) as (keyof Tally)[]) t[k] += r[k];
  return t;
}

export interface MemberRow extends Tally {
  id: string;
  name: string;
  teamId: string | null;
  teamName: string;
}

export interface TeamRow extends Tally {
  id: string | null;
  name: string;
  lead: string;
  size: number;
}

export async function performance(actor: Actor, f: CommandFilters, now: Date = new Date()) {
  const scope = await requireTab(actor, "business");
  const [{ range }, people] = await Promise.all([rangeFor(f, now), salesPeople(scope, f)]);

  const [leads, sources, teams, members, options] = await Promise.all([
    prisma.lead.findMany({
      where: { createdAt: { gte: range.from, lt: range.to }, owner: people },
      select: {
        ownerId: true,
        sourceId: true,
        opportunityId: true,
        owner: { select: { name: true, salesTeamId: true } },
      },
    }),
    prisma.leadSource.findMany({ select: { id: true, group: true } }),
    prisma.salesTeam.findMany({
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      select: { id: true, name: true, active: true, lead: { select: { name: true } } },
    }),
    prisma.user.findMany({
      where: { AND: [people, { salesTeamId: { not: null }, status: "active" }] },
      select: { id: true, name: true, salesTeamId: true },
    }),
    salesFilterOptions(scope),
  ]);
  const oppIds = leads.map((l) => l.opportunityId).filter((x): x is string => !!x);
  const opps = oppIds.length
    ? await prisma.opportunity.findMany({
        where: { id: { in: oppIds } },
        select: {
          id: true,
          proposals: { where: { sentAt: { not: null } }, select: { sentAt: true } },
          activities: { where: { type: { not: "note" } }, select: { occurredAt: true } },
          deal: {
            select: {
              id: true,
              cancelledAt: true,
              projects: { where: { deletedAt: null }, select: { stage: true, clientAcceptedAt: true } },
            },
          },
        },
      })
    : [];
  const dealIds = opps.map((o) => o.deal?.id).filter((x): x is string => !!x);
  const invoices = dealIds.length
    ? await prisma.invoice.findMany({
        where: { dealId: { in: dealIds } },
        select: { dealId: true, kind: true, status: true },
      })
    : [];

  const groupOf = new Map<string, LeadSourceGroup>(sources.map((s) => [s.id, s.group]));
  const oppOf = new Map(opps.map((o) => [o.id, o]));
  const invoicesOf = Map.groupBy(invoices, (i) => i.dealId!);
  const teamOf = new Map(teams.map((t) => [t.id, t]));

  const rows = new Map<string, MemberRow>();
  const rowFor = (id: string, name: string, teamId: string | null) => {
    let r = rows.get(id);
    if (!r)
      rows.set(id, (r = { id, name, teamId, teamName: (teamId && teamOf.get(teamId)?.name) || "No team", ...empty() }));
    return r;
  };
  for (const m of members) rowFor(m.id, m.name, m.salesTeamId);

  for (const l of leads) {
    const r = rowFor(l.ownerId, l.owner.name, l.owner.salesTeamId);
    r[(l.sourceId && groupOf.get(l.sourceId)) || "contact"]++;
    r.total++;
    const o = l.opportunityId ? oppOf.get(l.opportunityId) : undefined;
    if (!o) continue;
    const sentAt = o.proposals.map((p) => p.sentAt!.getTime());
    const step = funnelStep({
      firstSentAt: sentAt.length ? new Date(Math.min(...sentAt)) : null,
      activityAt: o.activities.map((a) => a.occurredAt),
      dealCancelled: !!o.deal?.cancelledAt,
      invoices: ((o.deal && invoicesOf.get(o.deal.id)) || []).map((i) => ({
        kind: i.kind,
        status: i.status,
        issued: ISSUED.includes(i.status),
      })),
    });
    if (reached(step, "quoted")) r.quoted++;
    if (reached(step, "followed_up")) r.followedUp++;
    if (reached(step, "advance")) r.advance++;
    if (reached(step, "final")) r.final++;
    if (reached(step, "done")) r.done++;
    // 16C: one state per sale. A deal delivered as several projects counts once, at its least advanced.
    const states =
      o.deal && !o.deal.cancelledAt
        ? o.deal.projects
            .map((p) => projectState(p.stage, !!p.clientAcceptedAt))
            .filter((s): s is ProjectState => s !== null)
        : [];
    if (states.length) {
      r.received++;
      const least = (["received", "ongoing", "completed", "servicing"] as const).find((s) => states.includes(s))!;
      if (least !== "received") r[least]++;
    }
  }

  const memberRows = [...rows.values()].sort(
    (a, b) => a.teamName.localeCompare(b.teamName) || b.total - a.total || a.name.localeCompare(b.name),
  );
  const byTeam = Map.groupBy(memberRows, (m) => m.teamId ?? NO_TEAM);
  const teamRows: TeamRow[] = [
    ...teams
      .filter((t) => byTeam.has(t.id))
      .map((t) => ({ id: t.id as string | null, name: t.name, lead: t.lead?.name ?? "No lead" })),
    ...(byTeam.has(NO_TEAM) ? [{ id: null, name: "No team", lead: "—" }] : []),
  ].map((t) => {
    const ms = byTeam.get(t.id ?? NO_TEAM)!;
    return { ...t, size: members.filter((m) => m.salesTeamId === t.id).length, ...sumTallies(ms) };
  });
  const company = sumTallies(memberRows);

  const counts: Record<FunnelStep, number> = {
    prospect: company.total,
    quoted: company.quoted,
    followed_up: company.followedUp,
    advance: company.advance,
    final: company.final,
    done: company.done,
  };
  return {
    range,
    options,
    /** A team lead's totals cover their teams only, so they are never called company totals. */
    totalLabel: scope.teamIds || f.teamId || f.memberId ? "Total" : "Company total",
    teams: teamRows,
    members: memberRows,
    company,
    funnel: FUNNEL_STEPS.map((s) => ({ step: s, label: FUNNEL_LABELS[s], count: counts[s] })),
    mix: [
      { key: "observation", label: "Observation", count: company.observation },
      { key: "referral", label: "Referral", count: company.referral },
      { key: "contact", label: "Contacts", count: company.contact },
    ],
  };
}

export type Performance = Awaited<ReturnType<typeof performance>>;

const num = (label: string) => ({ label, align: "right" as const });
const funnelCells = (t: Tally) =>
  [t.observation, t.referral, t.contact, t.total, t.quoted, t.followedUp, t.advance, t.final, t.done]
    .map(String)
    .concat(percent(t.done, t.total));
const opsCells = (t: Tally) =>
  [t.quoted, t.received, t.ongoing, t.completed, t.servicing].map(String).concat(percent(t.received, t.quoted, 0));
const FUNNEL_COLUMNS = [
  "Observ.",
  "Referral",
  "Contacts",
  "Total",
  "Quote & prop.",
  "Follow-ups",
  "Adv. & inv.",
  "Final inv.",
  "Sale done",
  "Conv.",
].map(num);
const OPS_COLUMNS = ["Quotations", "Received", "Ongoing", "Completed", "After service", "Quote → project"].map(num);

export function performanceTables(p: Performance, by: "team" | "member"): ReportTable[] {
  const team = by === "team";
  const idColumns = team
    ? [{ label: "Sales team" }, { label: "Lead · size" }]
    : [{ label: "Team member" }, { label: "Team" }];
  const ids = (r: TeamRow | MemberRow) => ("lead" in r ? [r.name, `${r.lead} · ${r.size}`] : [r.name, r.teamName]);
  const rows: (TeamRow | MemberRow)[] = team ? p.teams : p.members;
  return [
    {
      key: "funnel",
      title: team ? "Funnel by sales team" : "Funnel by team member",
      note: "Leads created in the period, and how far each one has got. Conversion = sale done ÷ total prospects.",
      columns: [...idColumns, ...FUNNEL_COLUMNS],
      rows: rows.map((r) => [...ids(r), ...funnelCells(r)]),
      total: [p.totalLabel, "", ...funnelCells(p.company)],
    },
    {
      key: "operation_stage",
      title: team ? "Operation stage by sales team" : "Operation stage by team member",
      note: "Received counts every project opened from these quotations; ongoing, completed and after service are where they are now.",
      columns: [idColumns[0], ...OPS_COLUMNS],
      rows: rows.map((r) => [r.name, ...opsCells(r)]),
      total: [p.totalLabel, ...opsCells(p.company)],
    },
  ];
}
