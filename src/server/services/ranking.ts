/**
 * Sales ranking (E-75): every signed-in person sees who sells best.
 *
 *  • a success is a won deal whose advance has been received: its advance invoice is fully paid. A deal billed without
 *    an advance (100% up front, net 30) succeeds when its first instalment is fully paid.
 *  • it counts on the day that money came in, for the opportunity's owner, with the deal's final value in LKR.
 *    A cancelled deal, or a payment that bounces, takes it away again.
 *  • most successes first, then the higher value; equal on both = the same place. No success yet = no place.
 *
 * The one list in the CRM that crosses E-73 on purpose, so it carries only a name, a count and a total: never a client,
 * a deal or anything that leads to one.
 */
import type { InvoiceKind, InvoiceStatus } from "@prisma/client";
import { prisma } from "@/server/db";
import { requireHuman } from "@/server/policies/access";
import type { Actor } from "@/server/policies/actor";
import { dec, roundMoney } from "@/lib/money";
import { periodContaining, type Period } from "@/lib/periods";

export const RANKING_VIEWS = ["month", "quarter", "year", "all"] as const;
export type RankingView = (typeof RANKING_VIEWS)[number];

export interface RankingRow {
  /** null = no success in the period yet. */
  rank: number | null;
  name: string;
  isYou: boolean;
  successes: number;
  /** LKR. */
  value: string;
}

interface Instalment {
  kind: InvoiceKind;
  status: InvoiceStatus;
  /** Days money came in for it (YYYY-MM-DD), bounced payments left out. */
  receivedOn: string[];
}

/** The day the deal's advance was fully received, or null. Recurring and voided invoices must already be left out. */
export function advanceReceivedOn(instalments: Instalment[]): string | null {
  const advances = instalments.filter((i) => i.kind === "advance");
  const days = (advances.length ? advances : instalments)
    .filter((i) => i.status === "paid" && i.receivedOn.length > 0)
    .map((i) => [...i.receivedOn].sort().at(-1)!);
  return days.sort()[0] ?? null;
}

export async function salesRanking(
  actor: Actor,
  view: RankingView,
  now: Date = new Date(),
): Promise<{ period: Period | null; rows: RankingRow[] }> {
  const user = await requireHuman(actor, { action: "ranking.view", entityType: "Ranking" });
  const period = view === "all" ? null : periodContaining(view, now);
  const seller = { status: "active" as const, roles: { some: { role: { key: "sales" } } } };
  const [people, deals, invoices] = await Promise.all([
    prisma.user.findMany({ where: seller, select: { id: true, name: true } }),
    prisma.deal.findMany({
      where: { cancelledAt: null, wonAt: { not: null }, opportunity: { deletedAt: null, owner: seller } },
      select: { id: true, finalValue: true, fxRate: true, opportunity: { select: { ownerId: true } } },
    }),
    prisma.invoice.findMany({
      where: { dealId: { not: null }, kind: { not: "recurring" }, status: { not: "void" } },
      select: {
        dealId: true,
        kind: true,
        status: true,
        allocations: {
          where: { payment: { status: { not: "bounced" } } },
          select: { payment: { select: { receivedOn: true } } },
        },
      },
    }),
  ]);

  const byDeal = Map.groupBy(invoices, (i) => i.dealId!);
  const scores = new Map(people.map((p) => [p.id, { ...p, successes: 0, value: dec(0) }]));
  for (const d of deals) {
    const on = advanceReceivedOn(
      (byDeal.get(d.id) ?? []).map((i) => ({
        kind: i.kind,
        status: i.status,
        receivedOn: i.allocations.map((a) => a.payment.receivedOn.toISOString().slice(0, 10)),
      })),
    );
    const score = scores.get(d.opportunity.ownerId);
    if (!on || !score || (period && (on < period.fromKey || on >= period.toKey))) continue;
    score.successes += 1;
    score.value = score.value.plus(roundMoney(d.finalValue.times(d.fxRate)));
  }

  const sorted = [...scores.values()].sort(
    (a, b) => b.successes - a.successes || b.value.comparedTo(a.value) || a.name.localeCompare(b.name),
  );
  let rank = 0;
  const rows = sorted.map((s, i): RankingRow => {
    const before = sorted[i - 1];
    if (!before || before.successes !== s.successes || !before.value.equals(s.value)) rank = i + 1;
    return {
      rank: s.successes > 0 ? rank : null,
      name: s.name,
      isYou: s.id === user.userId,
      successes: s.successes,
      value: s.value.toFixed(2),
    };
  });
  return { period, rows };
}
