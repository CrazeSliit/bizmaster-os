/** Ch.05 Finance: FIN-S1..S6, S10..S12 + FIN-04/05/06/10/12/13/14 and REN-06/S11. */
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { ForbiddenError, ValidationError } from "@/server/errors";
import { dispatchPendingEvents } from "@/server/events/dispatcher";
import { decideApproval } from "@/server/services/approvals";
import {
  approveInvoice,
  createCreditNote,
  createInvoiceDraft,
  duplicateInvoice,
  outstandingOf,
  receivables,
  requestVoid,
  requestWriteOff,
  runClientRenewalBilling,
  runInvoiceReminders,
  sendInvoice,
  updateInvoiceDraft,
  type InvoiceInput,
} from "@/server/services/finance/invoices";
import { applyCredit, markChequeBounced, recordPayment, requestRefund } from "@/server/services/finance/payments";
import {
  createBankAccount,
  importStatement,
  parseStatementAmount,
  parseStatementDate,
} from "@/server/services/finance/bank";
import { closeMonth, confirmReview, getMonthClose, reopenMonth } from "@/server/services/finance/month-close";
import { cashFlowForecast } from "@/server/services/finance/cashflow";
import { computePnl } from "@/server/services/finance/pnl";
import { exportMonth } from "@/server/services/finance/export";
import { assertPeriodOpen } from "@/server/services/finance/period";
import { periodFromKey } from "@/lib/periods";
import { actorFor, resetDb, userWithActor } from "./helpers";

beforeEach(resetDb);

const at = (local: string) => new Date(`${local}+05:30`);

async function team(now: Date) {
  const owner = await userWithActor(["owner"], { now });
  const finance = await userWithActor(["finance"], { now });
  const sales = await userWithActor(["sales"], { now });
  return { owner, finance, sales };
}

/** A fresh session (2FA just verified) at a given moment. */
const fresh = (userId: string, now: Date) => actorFor(userId, { now });

async function client(name = "Lanka Tiles") {
  return prisma.company.create({ data: { name, normalizedName: name.toLowerCase(), email: "accounts@lankatiles.lk" } });
}

const draft = (companyId: string, over: Partial<InvoiceInput> = {}): InvoiceInput => ({
  companyId,
  dueDate: "2026-12-10",
  lines: [{ description: "Website — 50% advance", quantity: "1", unitPrice: "100000" }],
  ...over,
});

async function issued(financeUserId: string, companyId: string, now: Date, over: Partial<InvoiceInput> = {}) {
  const f = await fresh(financeUserId, now);
  const d = await createInvoiceDraft(f, draft(companyId, over), now);
  const a = await approveInvoice(f, d.id, d.version, now);
  await sendInvoice(f, a.id, a.version, now);
  return prisma.invoice.findUniqueOrThrow({ where: { id: d.id } });
}

describe("FIN-S1 draft → approve → send", () => {
  it("allocates a gap-free number on approval, sends a DOC-02 named PDF and starts the collection clock", async () => {
    const now = at("2026-12-01T10:00:00");
    const { finance } = await team(now);
    const c = await client();
    const d = await createInvoiceDraft(finance.actor, draft(c.id), now);
    expect(d.status).toBe("draft");
    expect(d.number).toBeNull();
    const a = await approveInvoice(finance.actor, d.id, d.version, now);
    expect(a.number).toBe("INV-2026-0001");
    expect(a.issueDate?.toISOString().slice(0, 10)).toBe("2026-12-01");
    const sent = await sendInvoice(finance.actor, a.id, a.version, now);
    expect(sent.fileName).toBe("2026-12-01_LankaTiles_InvoiceINV20260001_v1.0.pdf");
    const inv = await prisma.invoice.findUniqueOrThrow({ where: { id: d.id } });
    expect(inv.status).toBe("sent");
    expect(inv.nextAction).toBe("Collect payment of INV-2026-0001");
    const file = await prisma.storedFile.findUniqueOrThrow({ where: { id: inv.fileId! } });
    expect(file.contentType).toBe("application/pdf");
    expect(await prisma.domainEvent.count({ where: { type: "invoice.sent", entityId: d.id } })).toBe(1);
  });

  it("approval needs Finance (E-87: the sign-in 2FA is enough); Sales has no Finance access", async () => {
    const now = at("2026-12-01T10:00:00");
    const { finance, sales } = await team(now);
    const c = await client();
    const d = await createInvoiceDraft(finance.actor, draft(c.id), now);
    const earlier = await actorFor(finance.user.id, { now: new Date(now.getTime() - 60 * 60_000) });
    expect((await approveInvoice(earlier, d.id, d.version, now)).status).toBe("approved");
    await expect(createInvoiceDraft(sales.actor, draft(c.id), now)).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe("FIN-S6 a sent invoice is immutable — credit note + corrected invoice", () => {
  it("blocks edits, issues a CN, and a full credit settles the invoice", async () => {
    const now = at("2026-12-01T10:00:00");
    const { finance } = await team(now);
    const c = await client();
    const inv = await issued(finance.user.id, c.id, now);
    await expect(
      updateInvoiceDraft(
        finance.actor,
        inv.id,
        draft(c.id, { lines: [{ description: "x line", quantity: "1", unitPrice: "90000" }] }),
        inv.version,
        now,
      ),
    ).rejects.toThrow(/credit note/);
    await expect(
      createCreditNote(finance.actor, inv.id, { amount: "150000", reason: "Wrong amount" }, now),
    ).rejects.toBeInstanceOf(ValidationError);
    const r = await createCreditNote(
      finance.actor,
      inv.id,
      { amount: "100000", reason: "Billed the wrong amount" },
      now,
    );
    expect(r.creditNote.number).toBe("CN-2026-0001");
    expect(r.invoice.status).toBe("void");
    const corrected = await duplicateInvoice(finance.actor, inv.id, now);
    expect(corrected.status).toBe("draft");
    expect(corrected.notes).toBe("Replaces invoice INV-2026-0001.");
  });
});

describe("FIN-S2 / FIN-04 reminders: −3, 0, +7, +14, +30", () => {
  it("creates collection tasks for the account owner, flags overdue, escalates +30 to the Owner", async () => {
    const t0 = at("2026-12-01T10:00:00");
    const { finance, owner } = await team(t0);
    const c = await client();
    const inv = await issued(finance.user.id, c.id, t0);
    expect((await runInvoiceReminders(at("2026-12-06T08:00:00"))).tasks).toBe(0);
    expect((await runInvoiceReminders(at("2026-12-07T08:00:00"))).tasks).toBe(1);
    expect((await runInvoiceReminders(at("2026-12-07T09:00:00"))).tasks).toBe(0);
    expect((await runInvoiceReminders(at("2026-12-10T08:00:00"))).tasks).toBe(1);
    const late = await runInvoiceReminders(at("2026-12-11T08:00:00"));
    expect(late.overdue).toBe(1);
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: inv.id } })).status).toBe("overdue");
    expect((await runInvoiceReminders(at("2026-12-17T08:00:00"))).tasks).toBe(1);
    // Missed runs: jumping to +30 creates only the latest step's task (no backlog spam).
    const r30 = await runInvoiceReminders(at("2027-01-09T08:00:00"));
    expect(r30).toMatchObject({ tasks: 1, escalated: 1 });
    const steps = await prisma.task.findMany({
      where: { relatedEntityId: inv.id, sourceKey: { contains: ":reminder:" } },
      orderBy: { createdAt: "asc" },
    });
    expect(steps.map((s) => s.sourceKey!.split(":").pop())).toEqual(["-3", "0", "7", "30"]);
    expect(steps.every((s) => s.ownerId === inv.ownerId)).toBe(true);
    expect(await prisma.task.count({ where: { ownerId: owner.user.id, sourceKey: { contains: ":escalate:" } } })).toBe(
      1,
    );
  });
});

describe("FIN-05 payments (recorded by Finance only, never automated)", () => {
  it("FIN-S3 partial payment → partly paid with the balance still chased", async () => {
    const now = at("2026-12-02T10:00:00");
    const { finance } = await team(now);
    const c = await client();
    const inv = await issued(finance.user.id, c.id, now);
    const { payment } = await recordPayment(
      finance.actor,
      {
        companyId: c.id,
        amount: "60000",
        method: "bank",
        reference: "TT-1",
        receivedOn: "2026-12-02",
        allocations: [{ invoiceId: inv.id, amount: "60000" }],
      },
      now,
    );
    expect(payment.number).toBe("RCPT-2026-0001");
    const after = await prisma.invoice.findUniqueOrThrow({ where: { id: inv.id } });
    expect(after.status).toBe("partly_paid");
    expect(outstandingOf(after).toString()).toBe("40000");
    expect(after.nextAction).toContain("40000.00");
    expect((await runInvoiceReminders(at("2026-12-07T08:00:00"))).tasks).toBe(1);
  });

  it("FIN-S4 over-payment → paid + customer credit, applied to the next invoice", async () => {
    const now = at("2026-12-02T10:00:00");
    const { finance } = await team(now);
    const c = await client();
    const first = await issued(finance.user.id, c.id, now);
    await expect(
      recordPayment(
        finance.actor,
        {
          companyId: c.id,
          amount: "120000",
          method: "bank",
          receivedOn: "2026-12-02",
          allocations: [{ invoiceId: first.id, amount: "120000" }],
        },
        now,
      ),
    ).rejects.toThrow(/allocate at most/);
    const { payment } = await recordPayment(
      finance.actor,
      {
        companyId: c.id,
        amount: "120000",
        method: "bank",
        receivedOn: "2026-12-02",
        allocations: [{ invoiceId: first.id, amount: "100000" }],
      },
      now,
    );
    expect(payment.unallocated.toString()).toBe("20000");
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: first.id } })).status).toBe("paid");
    const second = await issued(finance.user.id, c.id, now, {
      lines: [{ description: "Hosting renewal", quantity: "1", unitPrice: "15000" }],
    });
    const r = await applyCredit(finance.actor, payment.id, { invoiceId: second.id, amount: "15000" }, now);
    expect(r.status).toBe("paid");
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).unallocated.toString()).toBe("5000");
    const aging = await receivables(finance.actor, now);
    expect(aging.customers).toHaveLength(0);
  });

  it("FIN-S5 a bounced cheque reverses the payment, the invoice is overdue again, Finance gets a task", async () => {
    const t0 = at("2026-12-01T10:00:00");
    const { finance } = await team(t0);
    const c = await client();
    const inv = await issued(finance.user.id, c.id, t0);
    const { payment } = await recordPayment(
      finance.actor,
      {
        companyId: c.id,
        amount: "100000",
        method: "cheque",
        reference: "CHQ 004512",
        receivedOn: "2026-12-01",
        allocations: [{ invoiceId: inv.id, amount: "100000" }],
      },
      t0,
    );
    expect(payment.status).toBe("recorded");
    const later = at("2026-12-14T10:00:00");
    const f = await fresh(finance.user.id, later);
    const res = await markChequeBounced(f, payment.id, "Insufficient funds", later);
    expect(res.reversed[0]).toMatchObject({ status: "overdue" });
    const after = await prisma.invoice.findUniqueOrThrow({ where: { id: inv.id } });
    expect(after.amountPaid.toString()).toBe("0");
    expect(after.status).toBe("overdue");
    expect(
      await prisma.task.count({ where: { sourceKey: `payment:${payment.id}:bounced`, ownerId: finance.user.id } }),
    ).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: "payment.cheque_bounced", entityId: payment.id } })).toBe(1);
  });

  it("FIN-S12 a USD invoice paid in LKR at a different rate records the FX gain", async () => {
    const now = at("2026-12-02T10:00:00");
    const { finance } = await team(now);
    const c = await client();
    const inv = await issued(finance.user.id, c.id, now, {
      currency: "USD",
      fxRate: "300",
      lines: [{ description: "Chatbot setup", quantity: "1", unitPrice: "1000" }],
    });
    await expect(
      recordPayment(
        finance.actor,
        {
          companyId: c.id,
          amount: "310000",
          method: "bank",
          receivedOn: "2026-12-02",
          allocations: [{ invoiceId: inv.id, amount: "310000" }],
        },
        now,
      ),
    ).rejects.toThrow(/bank's LKR rate/);
    const { allocations } = await recordPayment(
      finance.actor,
      {
        companyId: c.id,
        amount: "310000",
        method: "bank",
        receivedOn: "2026-12-02",
        allocations: [{ invoiceId: inv.id, amount: "310000", rate: "310" }],
      },
      now,
    );
    expect(allocations[0]).toMatchObject({ invoiceAmount: "1000.00", fxGainLoss: "10000.00", status: "paid" });
    const pnl = await computePnl(prisma, periodFromKey("2026-12"));
    expect(pnl.fxGainLoss).toBe("10000.00");
    expect(pnl.revenue).toBe("300000.00");
  });

  it("P-4: only Finance or an Owner records money; a refund of credit needs the Owner", async () => {
    const now = at("2026-12-02T10:00:00");
    const { finance, owner } = await team(now);
    const admin = await userWithActor(["admin_ops"], { now });
    const c = await client();
    await expect(
      recordPayment(admin.actor, { companyId: c.id, amount: "1000", method: "cash", receivedOn: "2026-12-02" }, now),
    ).rejects.toBeInstanceOf(ForbiddenError);
    const { payment } = await recordPayment(
      finance.actor,
      { companyId: c.id, amount: "5000", method: "cash", receivedOn: "2026-12-02" },
      now,
    );
    const refund = await requestRefund(
      finance.actor,
      payment.id,
      { amount: "5000", reason: "Client cancelled the order" },
      now,
    );
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).unallocated.toString()).toBe("0");
    const approval = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: refund.approvalRequestId! } });
    expect(approval.ownerId).toBe(owner.user.id);
    await decideApproval(await fresh(owner.user.id, new Date()), approval.id, {
      decision: "reject",
      version: approval.version,
      comment: "Offer credit instead",
    });
    await dispatchPendingEvents({ now: new Date(Date.now() + 1000) });
    expect((await prisma.refund.findUniqueOrThrow({ where: { id: refund.id } })).status).toBe("rejected");
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).unallocated.toString()).toBe("5000");
  });
});

describe("FIN-02 / FIN-06 void and write-off need the Owner", () => {
  it("applies the void only after the Owner approves; a write-off closes the debt", async () => {
    const now = at("2026-12-02T10:00:00");
    const { finance, owner } = await team(now);
    const c = await client();
    const a = await issued(finance.user.id, c.id, now);
    const b = await issued(finance.user.id, c.id, now);
    const voidReq = await requestVoid(finance.actor, a.id, "Duplicate of another invoice", now);
    expect(voidReq.type).toBe("invoice_void");
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: a.id } })).status).toBe("sent");
    const o = await fresh(owner.user.id, new Date());
    await decideApproval(o, voidReq.id, { decision: "approve", version: voidReq.version });
    const wo = await requestWriteOff(finance.actor, b.id, "Client went out of business", now);
    await decideApproval(o, wo.id, { decision: "approve", version: wo.version });
    await dispatchPendingEvents({ now: new Date(Date.now() + 1000) });
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: a.id } })).status).toBe("void");
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: b.id } })).status).toBe("written_off");
  });
});

describe("FIN-12 bank reconciliation", () => {
  it("parses Sri Lankan statement formats", () => {
    expect(parseStatementDate("05/12/2026", "DD/MM/YYYY")).toBe("2026-12-05");
    expect(parseStatementDate("05-Dec-2026", "DD-MMM-YYYY")).toBe("2026-12-05");
    expect(parseStatementDate("31/02/2026", "DD/MM/YYYY")).toBeNull();
    expect(parseStatementAmount("1,250.00")).toBe("1250.00");
    expect(parseStatementAmount("(1,250.00)")).toBe("-1250.00");
    expect(parseStatementAmount("1250.00 DR")).toBe("-1250.00");
  });

  it("imports with the account's mapping, skips re-imported lines and auto-matches the payment (cheque realised)", async () => {
    const now = at("2026-12-08T10:00:00");
    const { finance } = await team(now);
    const c = await client();
    const inv = await issued(finance.user.id, c.id, at("2026-12-01T10:00:00"));
    const f = await fresh(finance.user.id, now);
    const { payment } = await recordPayment(
      f,
      {
        companyId: c.id,
        amount: "100000",
        method: "cheque",
        reference: "004512",
        receivedOn: "2026-12-04",
        allocations: [{ invoiceId: inv.id, amount: "100000" }],
      },
      now,
    );
    const acct = await createBankAccount(f, {
      name: "Current account",
      bankName: "Commercial Bank",
      accountLast4: "1234",
      balance: "500000",
      balanceAsOf: "2026-11-30",
    });
    const csv = [
      "Date,Description,Reference,Debit,Credit",
      '05/12/2026,CHQ DEPOSIT LANKA TILES,004512,,"100,000.00"',
      "06/12/2026,BANK CHARGES,,250.00,",
    ].join("\n");
    const r = await importStatement(f, acct.id, csv, now);
    expect(r).toMatchObject({ imported: 2, skipped: 0, matched: 1 });
    expect((await importStatement(f, acct.id, csv, now)).skipped).toBe(2);
    const p = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(p.status).toBe("realised");
    expect(p.reconciledAt).not.toBeNull();
    expect(await prisma.bankTransaction.count({ where: { status: "unmatched" } })).toBe(1);
    const flow = await cashFlowForecast(f, now);
    expect(flow.opening).toBe("599750.00");
  });
});

describe("FIN-S10 / FIN-S11 month close and period lock", () => {
  it("is blocked by missing receipts; closes when all checks pass; a closed month is locked until the Owner reopens it", async () => {
    const now = at("2026-12-03T10:00:00");
    const { finance, owner } = await team(now);
    const cat = await prisma.expenseCategory.findUniqueOrThrow({ where: { key: "travel" } });
    const base = {
      categoryId: cat.id,
      payeeName: "PickMe",
      description: "Client visit taxi",
      amount: "2500",
      baseAmount: "2500",
      paymentMethod: "card" as const,
      responsibleUserId: finance.user.id,
      type: "one_off" as const,
      status: "paid" as const,
      date: new Date("2026-11-15T00:00:00Z"),
    };
    await prisma.expense.create({ data: { ...base, number: "EXP-2026-0001" } });
    await prisma.expense.create({ data: { ...base, number: "EXP-2026-0002" } });
    const view = await getMonthClose(finance.actor, "2026-11", now);
    const receipts = view.checks.find((c) => c.key === "receipts")!;
    expect(receipts.ok).toBe(false);
    expect(receipts.blockers).toHaveLength(2);
    await expect(closeMonth(finance.actor, "2026-11", now)).rejects.toThrow(/receipts/);
    const file = await prisma.storedFile.create({
      data: { fileName: "r.pdf", contentType: "application/pdf", sizeBytes: 10, sha256: "x", storageKey: "x/y.pdf" },
    });
    await prisma.expense.updateMany({ data: { receiptFileId: file.id } });
    await expect(confirmReview(finance.actor, "2026-11", now)).rejects.toBeInstanceOf(ForbiddenError);
    await confirmReview(owner.actor, "2026-11", now);
    const closed = await closeMonth(finance.actor, "2026-11", now);
    expect(closed.status).toBe("closed");
    await expect(assertPeriodOpen(prisma, new Date("2026-11-20T00:00:00Z"))).rejects.toThrow(/closed/);
    await expect(
      recordPayment(
        finance.actor,
        { companyId: (await client()).id, amount: "1000", method: "cash", receivedOn: "2026-11-30" },
        now,
      ),
    ).rejects.toThrow(/closed/);
    await expect(reopenMonth(finance.actor, "2026-11", "Late supplier bill arrived")).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await expect(reopenMonth(owner.actor, "2026-11", "late")).rejects.toBeInstanceOf(ValidationError);
    const reopened = await reopenMonth(owner.actor, "2026-11", "Late supplier bill arrived for November");
    expect(reopened.status).toBe("reopened");
    await assertPeriodOpen(prisma, new Date("2026-11-20T00:00:00Z"));
    // The Owner's review is needed again before the month can be closed again.
    expect((await getMonthClose(finance.actor, "2026-11", now)).checks.find((c) => c.key === "reviewed")!.ok).toBe(
      false,
    );
  });

  it("a month that hasn't ended can't be closed", async () => {
    const now = at("2026-12-03T10:00:00");
    const { owner } = await team(now);
    await confirmReview(owner.actor, "2026-12", now);
    await expect(closeMonth(owner.actor, "2026-12", now)).rejects.toThrow(/hasn't ended/);
  });
});

describe("FIN-10 / FIN-13 / FIN-14 cash flow, P&L, export", () => {
  it("forecasts receipts × collection probability and recurring outflows over 13 weeks", async () => {
    const now = at("2026-12-01T10:00:00");
    const { finance } = await team(now);
    const c = await client();
    await issued(finance.user.id, c.id, now, { dueDate: "2026-12-10" });
    const vendor = await prisma.vendor.create({
      data: {
        number: "VEN-2026-0001",
        name: "Dialog",
        serviceProvided: "Internet",
        status: "approved",
        ownerId: finance.user.id,
      },
    });
    const cat = await prisma.expenseCategory.findUniqueOrThrow({ where: { key: "internet_phone" } });
    await prisma.recurringExpense.create({
      data: {
        name: "Office fibre",
        vendorId: vendor.id,
        categoryId: cat.id,
        amount: "12000",
        nextDueDate: new Date("2026-12-05T00:00:00Z"),
        ownerId: finance.user.id,
      },
    });
    const f = await cashFlowForecast(finance.actor, now);
    expect(f.weeks).toHaveLength(13);
    const w = f.weeks.find((x) => x.fromKey === "2026-12-07")!;
    expect(w.inflow).toBe("90000.00");
    const first = f.weeks[0];
    expect(first.outflow).toBe("12000.00");
    // Monthly: Dec, Jan, Feb (13 weeks from 30 Nov).
    expect(f.weeks.flatMap((x) => x.items).filter((i) => i.kind === "recurring")).toHaveLength(3);
  });

  it("P&L revenue is net of tax and credit notes; the export needs step-up and is provisional before close", async () => {
    const now = at("2026-12-01T10:00:00");
    const { finance } = await team(now);
    const c = await client();
    const vat = await prisma.taxRate.findFirstOrThrow({ where: { appliesTo: "sales" } });
    const inv = await issued(finance.user.id, c.id, now, {
      lines: [{ description: "Website", quantity: "1", unitPrice: "100000", taxRateId: vat.id }],
    });
    await createCreditNote(finance.actor, inv.id, { amount: "10000", reason: "Agreed reduction" }, now);
    const pnl = await computePnl(prisma, periodFromKey("2026-12"));
    expect(pnl.revenue).toBe("90000.00");
    expect(Number(pnl.taxCollected)).toBeGreaterThan(0);
    const out = await exportMonth(finance.actor, "2026-12", "invoices", now);
    expect(out.fileName).toBe("2026-12_BIZmaster_invoices_provisional.csv");
    expect(out.csv.split("\r\n")[1]).toContain("INV-2026-0001");
    expect(await prisma.auditLog.count({ where: { action: "export", entityType: "AccountingExport" } })).toBe(1);
  });
});

describe("REN-06 / REN-S11 client-billable renewals", () => {
  it("drafts the client invoice at 60 days and escalates when it is unpaid 7 days before renewal", async () => {
    const now = at("2026-12-01T10:00:00");
    const { finance, owner } = await team(now);
    const c = await client("Galle Spice");
    await prisma.company.update({ where: { id: c.id }, data: { accountManagerId: finance.user.id } });
    const r = await prisma.renewalItem.create({
      data: {
        kind: "hosting",
        name: "gallespice.lk hosting",
        provider: "Hostinger",
        ownership: "client_billable",
        clientCompanyId: c.id,
        cost: "45000",
        billingCycle: "annual",
        renewalDate: new Date("2027-01-20T00:00:00Z"),
        reminderOffsets: [90, 60, 30, 7],
        ownerId: owner.user.id,
        nextAction: "Review",
        nextActionDueAt: now,
      },
    });
    expect((await runClientRenewalBilling(at("2026-11-20T08:00:00"))).drafts).toBe(0);
    expect((await runClientRenewalBilling(at("2026-11-21T08:00:00"))).drafts).toBe(1);
    expect((await runClientRenewalBilling(at("2026-11-22T08:00:00"))).drafts).toBe(0);
    const inv = await prisma.invoice.findFirstOrThrow({ where: { renewalId: r.id } });
    expect(inv.dueDate.toISOString().slice(0, 10)).toBe("2027-01-06");
    expect(inv.total.toString()).toBe("45000");
    const esc = await runClientRenewalBilling(at("2027-01-13T08:00:00"));
    expect(esc.escalations).toBe(1);
    expect(
      await prisma.task.count({ where: { relatedEntityId: r.id, sourceKey: { contains: "client-unpaid" } } }),
    ).toBe(2);
  });
});
