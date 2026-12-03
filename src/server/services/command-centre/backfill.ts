/**
 * One-off for data from before the Command Centre (v1.1 16I): every invoice got the kind "final" when the
 * column was added, so instalments and renewal invoices need theirs. The kind is worked out from the
 * deal's own payment schedule, so running it again changes nothing. An invoice whose label was edited
 * matches no instalment and is left for a person to check.
 */
import { prisma } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { systemActor } from "@/server/policies/actor";
import type { PaymentScheduleItem } from "@/server/services/crm/pipeline";
import { instalmentKind, type InvoiceKindKey } from "@/lib/command";

export interface KindBackfill {
  changes: { id: string; number: string | null; from: InvoiceKindKey; to: InvoiceKindKey }[];
  /** Deal invoices that match no instalment of their deal. */
  unmatched: { id: string; number: string | null; label: string | null }[];
}

export async function planInvoiceKinds(): Promise<KindBackfill> {
  const invoices = await prisma.invoice.findMany({
    where: { OR: [{ dealId: { not: null } }, { renewalId: { not: null } }] },
    orderBy: { createdAt: "asc" },
    select: { id: true, number: true, kind: true, dealId: true, renewalId: true, scheduleLabel: true, status: true },
  });
  const dealIds = [...new Set(invoices.map((i) => i.dealId).filter((x): x is string => !!x))];
  const deals = await prisma.deal.findMany({
    where: { id: { in: dealIds } },
    select: { id: true, paymentSchedule: true },
  });
  const scheduleOf = new Map(deals.map((d) => [d.id, (d.paymentSchedule as PaymentScheduleItem[] | null) ?? []]));
  const plan: KindBackfill = { changes: [], unmatched: [] };
  for (const i of invoices) {
    let to: InvoiceKindKey;
    if (i.renewalId) to = "recurring";
    else {
      const schedule = scheduleOf.get(i.dealId!) ?? [];
      const index = schedule.findIndex((s) => s.label === i.scheduleLabel);
      if (index < 0) {
        if (i.status !== "void") plan.unmatched.push({ id: i.id, number: i.number, label: i.scheduleLabel });
        continue;
      }
      to = instalmentKind(index, schedule.length);
    }
    if (to !== i.kind) plan.changes.push({ id: i.id, number: i.number, from: i.kind, to });
  }
  return plan;
}

/** Applies the plan in one transaction, audited as a system job. */
export async function applyInvoiceKinds(): Promise<KindBackfill> {
  const plan = await planInvoiceKinds();
  if (!plan.changes.length) return plan;
  const actor = systemActor("command-centre.backfill");
  await prisma.$transaction(async (tx) => {
    for (const to of ["advance", "interim", "final", "recurring"] as const) {
      const ids = plan.changes.filter((c) => c.to === to).map((c) => c.id);
      if (ids.length) await tx.invoice.updateMany({ where: { id: { in: ids } }, data: { kind: to } });
    }
    await writeAudit(tx, {
      actor,
      action: "invoice.kind_backfill",
      entityType: "Invoice",
      entityId: "all",
      meta: { changes: plan.changes, unmatched: plan.unmatched.length },
    });
  });
  return plan;
}
