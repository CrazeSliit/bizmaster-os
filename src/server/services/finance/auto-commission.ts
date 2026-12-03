/**
 * AUT-17 (E-81, owner's choices 2026-12-02): when Finance confirms a customer payment, the sale's commission is
 * entered for approval — once when the advance invoice is paid, and once when the whole sale is paid (after the
 * project). Each time it is worked out on the part paid since the last time, before tax, in LKR:
 *
 *  • Salesperson (the deal's owner)  = Commission % (Settings)
 *  • Management OR                   = Management OR %, shared equally by the management team
 *  • Operation                       = Operation commission %, shared equally by the operation team
 *  • Partners                        = their own terms, earned on the partner ledger as the cash arrives (E-69)
 *
 * Incentives stay manual. Every entry waits for Finance, and the CEO above the limit, like any other: this rule
 * creates records only and never approves or pays (P-4, AUT-E6). Each step of a deal is recorded in the audit
 * log, so a payment handled twice, or a later payment, never counts the same money again.
 */
import type { DomainEvent } from "@prisma/client";
import type { Tx } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { systemActor } from "@/server/policies/actor";
import { createAutomaticCommissionTx } from "@/server/services/finance/staff-payments";
import { getSetting } from "@/server/services/settings";
import { isSaleDone, payTeam, rupees, splitEvenly } from "@/lib/command";
import { dec, roundMoney, type Decimal } from "@/lib/money";

const RUN = "commission.run";
export const COMMISSION_STEPS = { advance: "advance", full: "full payment" } as const;
type Step = keyof typeof COMMISSION_STEPS;

interface Share {
  employeeId: string;
  userId: string | null;
  amount: Decimal;
  why: string;
}

/** Who gets what of one paid part. Nothing for a role whose % is 0 or who has nobody. */
export function commissionShares(
  base: Decimal,
  pct: { commissionPct: number; managementOrPct: number; operationPct: number },
  people: {
    salesperson: { id: string; userId: string | null } | null;
    management: { id: string; userId: string | null }[];
    operation: { id: string; userId: string | null }[];
  },
): Share[] {
  const out: Share[] = [];
  const part = (p: number) => roundMoney(base.times(p).dividedBy(100));
  if (people.salesperson && pct.commissionPct > 0)
    out.push({
      employeeId: people.salesperson.id,
      userId: people.salesperson.userId,
      amount: part(pct.commissionPct),
      why: `salesperson ${pct.commissionPct}%`,
    });
  const shared = (list: { id: string; userId: string | null }[], p: number, label: string) => {
    if (!list.length || p <= 0) return;
    splitEvenly(part(p), list.length).forEach((amount, i) =>
      out.push({
        employeeId: list[i].id,
        userId: list[i].userId,
        amount,
        why: `${label} ${p}%${list.length > 1 ? `, shared by ${list.length}` : ""}`,
      }),
    );
  };
  shared(people.management, pct.managementOrPct, "management OR");
  shared(people.operation, pct.operationPct, "operation");
  return out.filter((s) => s.amount.gt(0));
}

/** The `payment.recorded` handler. */
export async function commissionsForPayment(tx: Tx, e: DomainEvent, now: Date = new Date()) {
  const payment = await tx.payment.findUnique({
    where: { id: e.entityId },
    select: {
      id: true,
      number: true,
      status: true,
      receivedOn: true,
      recordedById: true,
      allocations: { select: { invoiceId: true } },
    },
  });
  if (!payment || payment.status === "bounced" || !payment.allocations.length) return;
  const paidIds = new Set(payment.allocations.map((a) => a.invoiceId));
  const touched = await tx.invoice.findMany({
    where: { id: { in: [...paidIds] }, dealId: { not: null }, kind: { not: "recurring" } },
    select: { dealId: true },
  });
  const dealIds = [...new Set(touched.map((t) => t.dealId!))].sort();
  if (!dealIds.length) return;
  const settings = await getSetting(tx, "finance.staffPay");
  const receivedKey = payment.receivedOn.toISOString().slice(0, 10);
  const employees = await tx.employee.findMany({
    where: { status: { notIn: ["candidate", "exited"] }, joinDate: { lte: payment.receivedOn } },
    orderBy: { fullName: "asc" },
    select: { id: true, userId: true, department: true, user: { select: { salesTeamId: true } } },
  });
  const team = (k: "management" | "operation") =>
    employees
      .filter((x) => payTeam(!!x.user?.salesTeamId, x.department) === k)
      .map((x) => ({ id: x.id, userId: x.userId }));

  for (const dealId of dealIds) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`commission-deal:${dealId}`}))`;
    const deal = await tx.deal.findUnique({
      where: { id: dealId },
      select: { id: true, number: true, cancelledAt: true, opportunity: { select: { ownerId: true } } },
    });
    if (!deal || deal.cancelledAt) continue;
    const invoices = await tx.invoice.findMany({
      where: { dealId, kind: { not: "recurring" }, status: { not: "void" } },
      select: {
        id: true,
        kind: true,
        status: true,
        subtotal: true,
        discountTotal: true,
        fxRate: true,
        creditNotes: { where: { status: "approved" }, select: { amount: true } },
      },
    });
    // The Sales tab's own value of a part: before tax, less credit notes, in LKR at the invoice's rate.
    const net = (i: (typeof invoices)[number]) =>
      roundMoney(
        i.subtotal
          .minus(i.discountTotal)
          .minus(i.creditNotes.reduce((t, c) => t.plus(c.amount), dec(0)))
          .times(i.fxRate),
      );
    const done = await tx.auditLog.findMany({
      where: { entityType: "Deal", entityId: dealId, action: RUN },
      select: { diff: true },
    });
    const doneSteps = new Map(
      done.map((d) => {
        const meta = (d.diff as { meta?: { step?: Step; base?: string } } | null)?.meta;
        return [meta?.step, dec(meta?.base ?? "0")] as const;
      }),
    );

    const steps: { step: Step; base: Decimal }[] = [];
    const advance = invoices.find((i) => i.kind === "advance");
    if (advance && advance.status === "paid" && paidIds.has(advance.id) && !doneSteps.has("advance"))
      steps.push({ step: "advance", base: net(advance) });
    if (isSaleDone(invoices.map((i) => ({ kind: i.kind, status: i.status, issued: true }))) && !doneSteps.has("full")) {
      const counted = doneSteps.get("advance") ?? steps.find((s) => s.step === "advance")?.base ?? dec(0);
      const whole = invoices.reduce((t, i) => t.plus(net(i)), dec(0));
      steps.push({ step: "full", base: whole.minus(counted) });
    }

    const salesperson = employees.find((x) => x.userId === deal.opportunity.ownerId) ?? null;
    for (const { step, base } of steps) {
      const shares = base.gt(0)
        ? commissionShares(base, settings, {
            salesperson: salesperson && { id: salesperson.id, userId: salesperson.userId },
            management: team("management"),
            operation: team("operation"),
          })
        : [];
      let made = 0;
      for (const s of shares) {
        const row = await createAutomaticCommissionTx(
          tx,
          {
            employeeId: s.employeeId,
            employeeUserId: s.userId,
            month: receivedKey.slice(0, 7),
            amount: s.amount,
            reason: `${COMMISSION_STEPS[step]} of ${deal.number}, ${s.why} of LKR ${rupees(base)} (payment ${payment.number})`,
            madeById: payment.recordedById,
            approvalLimit: settings.approvalLimit,
          },
          now,
        );
        if (row) made++;
      }
      // The step is recorded even when nothing was due, so the money is never counted twice.
      await writeAudit(tx, {
        actor: systemActor("finance.commission"),
        action: RUN,
        entityType: "Deal",
        entityId: dealId,
        sensitivity: "hr",
        meta: { step, base: base.toFixed(2), payment: payment.number, entries: made, salesperson: !!salesperson },
      });
    }
  }
}
