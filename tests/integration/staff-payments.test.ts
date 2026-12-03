/** Finance tab and pay entries (v1.1 guide 16H, E-67): totals, two people, limits, corrections, encryption, access. */
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { ConflictError, ForbiddenError, ValidationError } from "@/server/errors";
import { decryptField, encryptField } from "@/server/security/crypto";
import { pay, payTables, splitSalary } from "@/server/services/command-centre/pay";
import { exportTab, reportCsv, tabReport } from "@/server/services/command-centre/report";
import {
  approveStaffPayment,
  createStaffPayment,
  markStaffPaymentPaid,
  needsOwner,
  rejectStaffPayment,
} from "@/server/services/finance/staff-payments";
import { readSetting, updateSetting } from "@/server/services/settings";
import { dec } from "@/lib/money";
import { auditEntries, createUser, resetDb, userWithActor } from "./helpers";

beforeEach(resetDb);

const at = (local: string) => new Date(`${local}+05:30`);
const day = (key: string) => new Date(`${key}T00:00:00Z`);
const NOW = at("2026-11-27T10:00:00");
let seq = 0;

async function employee(
  fullName: string,
  o: { department?: string; userId?: string; basic?: string; allowance?: string; joined?: string } = {},
) {
  const e = await prisma.employee.create({
    data: {
      empNo: `EMP-P-${++seq}`,
      fullName,
      jobTitle: "Staff",
      department: o.department ?? "Development",
      joinDate: day(o.joined ?? "2025-01-06"),
      status: "active",
      userId: o.userId,
    },
  });
  if (o.basic) await salary(e.id, o.basic, o.joined ?? "2025-01-06", o.allowance);
  return e;
}
const salary = (employeeId: string, basic: string, from: string, allowance = "0", status = "approved") =>
  prisma.compensation.create({
    data: {
      employeeId,
      basicEncrypted: encryptField(basic),
      allowanceEncrypted: encryptField(allowance),
      effectiveFrom: day(from),
      status,
      approvedAt: status === "approved" ? day(from) : null,
      reason: "Test",
    },
  });

async function team() {
  const owner = await userWithActor(["owner"], { now: NOW });
  const f1 = await userWithActor(["finance"], { now: NOW });
  const f2 = await userWithActor(["finance"], { now: NOW });
  const rep = await createUser(["sales"], { name: "Nimal" });
  const nimal = await employee("Nimal Perera", { department: "Sales", userId: rep.id, basic: "60000" });
  const yasas = await employee("Yasas Gunawardena", { basic: "140000" });
  const set = async (v: { commissionPct: number; approvalLimit: number; managementOrPct?: number }) => {
    const row = await prisma.setting.findUnique({ where: { key: "finance.staffPay" } });
    await updateSetting(owner.actor, "finance.staffPay", v, row?.version ?? 0);
  };
  return { owner, f1, f2, rep, nimal, yasas, set };
}
type Team = Awaited<ReturnType<typeof team>>;

const entry = (t: Team, o: Partial<Parameters<typeof createStaffPayment>[1]> = {}) =>
  createStaffPayment(
    t.f1.actor,
    { employeeId: t.nimal.id, type: "incentive", month: "2026-11", amount: "10000", reason: "Target reached", ...o },
    NOW,
  );
const status = async (id: string) => (await prisma.staffPayment.findUniqueOrThrow({ where: { id } })).status;
const current = (id: string) => prisma.staffPayment.findUniqueOrThrow({ where: { id } });

/** Approved by Finance, and by the CEO when that is needed. */
async function approved(t: Team, o: Parameters<typeof entry>[1] = {}) {
  const e = await entry(t, o);
  await approveStaffPayment(t.owner.actor, e.id, e.version, NOW);
  return current(e.id);
}

async function closedDeal(ownerId: string, value: string, paidOn: string) {
  const name = `Client ${++seq}`;
  const company = await prisma.company.create({ data: { name, normalizedName: name.toLowerCase() } });
  const opp = await prisma.opportunity.create({
    data: { number: `OPP-P-${++seq}`, companyId: company.id, title: "Work", ownerId, stage: "WON" },
  });
  const deal = await prisma.deal.create({
    data: {
      number: `DEAL-P-${++seq}`,
      opportunityId: opp.id,
      outcome: "won",
      finalValue: value,
      paymentTerms: "net_30",
      wonAt: NOW,
    },
  });
  const inv = await prisma.invoice.create({
    data: {
      companyId: company.id,
      dealId: deal.id,
      kind: "final",
      dueDate: day(paidOn),
      issueDate: day(paidOn),
      subtotal: value,
      taxTotal: "999",
      total: dec(value).plus(999),
      amountPaid: dec(value).plus(999),
      status: "paid",
      ownerId,
    },
  });
  await prisma.payment.create({
    data: {
      number: `PAY-P-${++seq}`,
      companyId: company.id,
      amount: inv.total,
      method: "bank",
      receivedOn: day(paidOn),
      recordedById: ownerId,
      allocations: { create: { invoiceId: inv.id, amount: inv.total } },
    },
  });
}

describe("16H totals", () => {
  it("team totals are the sum of their people, the grand total the sum of the teams, and payable = its parts", async () => {
    const t = await team();
    await approved(t, { amount: "96000", type: "commission" });
    await approved(t, { amount: "25000" });
    await approved(t, { amount: "30000", type: "bonus" });
    await approved(t, { employeeId: t.yasas.id, amount: "30000" });
    await entry(t, { amount: "7777", reason: "Still waiting" });
    const p = await pay(t.f1.actor, {}, NOW);
    const [sales, management, operation] = p.teams;
    expect(p.teams.map((x) => x.key)).toEqual(["sales", "management", "operation", "partner"]);
    expect(
      sales.rows.map((r) => [
        r.name,
        r.salary.toString(),
        r.commission.toString(),
        r.incentive.toString(),
        r.bonus.toString(),
        r.total.toString(),
        r.waiting.toString(),
      ]),
    ).toEqual([["Nimal Perera", "60000", "96000", "25000", "30000", "211000", "7777"]]);
    expect(management.rows).toEqual([]);
    expect(operation.rows[0].total.toString()).toBe("170000");
    for (const r of [...sales.rows, ...operation.rows])
      expect(r.salary.plus(r.commission).plus(r.incentive).plus(r.bonus).plus(r.promotion).eq(r.total)).toBe(true);
    expect(p.payable.toString()).toBe("381000");
    const tables = payTables(p);
    expect(tables.find((x) => x.key === "pay_sales")!.total).toEqual([
      "Team total",
      "60,000",
      "96,000",
      "25,000",
      "30,000",
      "—",
      "211,000",
      "7,777",
    ]);
  });

  it("rejected and waiting entries are never payable; other months stay out", async () => {
    const t = await team();
    const e = await entry(t);
    await rejectStaffPayment(t.f2.actor, e.id, { reason: "Not agreed", version: e.version }, NOW);
    await approved(t, { month: "2026-10", reason: "October target" });
    expect((await pay(t.f1.actor, { period: "2026-11" }, NOW)).payable.toString()).toBe("200000");
    expect((await pay(t.f1.actor, { period: "2026-10" }, NOW)).payable.toString()).toBe("210000");
  });

  it("promotion is the increase of the month, never paid on top of the new salary", async () => {
    const t = await team();
    await salary(t.nimal.id, "75000", "2026-11-01");
    await salary(t.yasas.id, "150000", "2026-12-01");
    await salary(t.yasas.id, "999999", "2026-11-10", "0", "pending_approval");
    const p = await pay(t.f1.actor, {}, NOW);
    expect([p.teams[0].rows[0].salary.toString(), p.teams[0].rows[0].promotion.toString()]).toEqual(["60000", "15000"]);
    expect([p.teams[2].rows[0].salary.toString(), p.teams[2].rows[0].promotion.toString()]).toEqual(["140000", "0"]);
    const dec26 = await pay(t.f1.actor, { period: "2026-12" }, at("2026-12-05T10:00:00"));
    expect([dec26.teams[0].rows[0].salary.toString(), dec26.teams[0].rows[0].promotion.toString()]).toEqual([
      "75000",
      "0",
    ]);
  });

  it("splits salary and promotion without ever exceeding what is paid", () => {
    const s = (a: string | null, b: string | null, g: string | null) => {
      const r = splitSalary(a === null ? null : dec(a), b === null ? null : dec(b), g === null ? null : dec(g));
      return [r.salary.toString(), r.promotion.toString()];
    };
    expect(s(null, "50000", null)).toEqual(["50000", "0"]);
    expect(s("60000", "75000", null)).toEqual(["60000", "15000"]);
    expect(s("60000", "75000", "70000")).toEqual(["55000", "15000"]);
    expect(s("60000", "75000", "10000")).toEqual(["0", "10000"]);
    expect(s("60000", "50000", null)).toEqual(["50000", "0"]);
    expect(s(null, null, null)).toEqual(["0", "0"]);
  });

  it("uses the approved payroll run for the salary once there is one", async () => {
    const t = await team();
    const run = await prisma.payrollRun.create({ data: { period: "2026-11", status: "draft" } });
    await prisma.payslip.create({
      data: {
        payrollRunId: run.id,
        employeeId: t.nimal.id,
        dataEncrypted: encryptField(JSON.stringify({ gross: "57000.00" })),
      },
    });
    expect((await pay(t.f1.actor, {}, NOW)).teams[0].rows[0].salary.toString()).toBe("60000");
    await prisma.payrollRun.update({ where: { id: run.id }, data: { status: "approved" } });
    expect((await pay(t.f1.actor, {}, NOW)).teams[0].rows[0].salary.toString()).toBe("57000");
  });

  it("suggests commission as a share of the sales settled in the month, before tax, less what is entered", async () => {
    const t = await team();
    await t.set({ commissionPct: 5, approvalLimit: 0 });
    await closedDeal(t.rep.id, "200000", "2026-11-05");
    await closedDeal(t.rep.id, "40000.50", "2026-11-20");
    await closedDeal(t.rep.id, "900000", "2026-10-20");
    await closedDeal(t.owner.user.id, "1000", "2026-11-03");
    await entry(t, { type: "commission", amount: "2000", reason: "Part of November" });
    const p = await pay(t.f1.actor, {}, NOW);
    expect(
      p.suggestions.map((s) => [
        s.name,
        s.deals,
        s.value.toFixed(2),
        s.suggested.toFixed(2),
        s.entered.toFixed(2),
        s.left.toFixed(2),
      ]),
    ).toEqual([["Nimal Perera", 2, "240000.50", "12000.03", "2000.00", "10000.03"]]);
    expect(p.unmatchedSales).toBe(1);
    // A suggestion pays nothing by itself.
    expect(p.teams[0].rows[0].commission.toString()).toBe("0");
  });
});

describe("16H E-77 where sales go", () => {
  const SPLIT = {
    companyPct: 50,
    salesPct: 30,
    expensesPct: 20,
    salesTeamPct: 40,
    managementPct: 20,
    operationPct: 20,
    partnerPct: 20,
  };
  const setSplit = async (t: Team, v: Record<string, number>) => {
    const row = await prisma.setting.findUnique({ where: { key: "finance.salesSplit" } });
    return updateSetting(t.owner.actor, "finance.salesSplit", v, row?.version ?? 0);
  };
  const expense = async (t: Team, amount: string, date: string, status: "approved" | "rejected" | "paid") => {
    const category = await prisma.expenseCategory.findFirstOrThrow();
    // An approved expense is waiting to be paid, so it carries its next action (DB check constraint).
    const next = status === "approved" ? { nextAction: "Pay the vendor", nextActionDueAt: NOW } : {};
    await prisma.expense.create({
      data: {
        number: `EXP-P-${++seq}`,
        date: day(date),
        categoryId: category.id,
        payeeName: "Vendor",
        description: "Test",
        amount,
        baseAmount: amount,
        paymentMethod: "bank",
        responsibleUserId: t.owner.user.id,
        status,
        ...next,
      },
    });
  };
  const ledger = async (partnerId: string, type: "accrual" | "payout", amount: string, month: string) =>
    prisma.partnerLedgerEntry.create({ data: { partnerId, type, amount, month, reason: "Test" } });

  it("E-77 splits the month's sales into Company / Sales / Expenses and the Sales share into four teams, against actuals", async () => {
    const t = await team();
    await t.set({ commissionPct: 0, approvalLimit: 0 });
    await setSplit(t, SPLIT);
    const md = await employee("Director One", { department: "Management", basic: "300000" });
    const partner = await prisma.partner.create({ data: { name: "Partner One", services: "Hosting" } });
    await closedDeal(t.rep.id, "200000", "2026-11-05");
    await closedDeal(t.rep.id, "900000", "2026-10-20");

    await approved(t, { type: "commission", amount: "5000", reason: "November commission" });
    await entry(t, { amount: "2000", reason: "Waiting incentive" });
    const no = await entry(t, { amount: "8888", reason: "Not agreed" });
    await rejectStaffPayment(t.f2.actor, no.id, { reason: "Not agreed with the team", version: no.version }, NOW);
    await approved(t, { type: "bonus", amount: "9999", reason: "Bonus is not in the split" });
    await approved(t, { employeeId: md.id, type: "commission", amount: "3000", reason: "OR November" });
    await approved(t, { employeeId: md.id, amount: "1000", reason: "Management incentive" });
    await approved(t, { employeeId: t.yasas.id, amount: "1500", reason: "Operation incentive" });
    await ledger(partner.id, "accrual", "4000", "2026-11");
    await ledger(partner.id, "payout", "-4000", "2026-11");
    await ledger(partner.id, "accrual", "7000", "2026-10");
    await expense(t, "20000", "2026-11-10", "approved");
    await expense(t, "7000", "2026-11-11", "rejected");
    await expense(t, "5000", "2026-10-30", "paid");

    const p = await pay(t.f1.actor, {}, NOW);
    expect(p.teams[1].rows.map((r) => [r.name, r.commission.toString(), r.incentive.toString()])).toEqual([
      ["Director One", "3000", "1000"],
    ]);
    const s = p.split;
    expect([s.set, s.teamsSet, s.sales.toString(), s.deals]).toEqual([true, true, "200000", 1]);
    expect(s.shares.map((x) => [x.key, x.planned?.toString(), x.actual.toString()])).toEqual([
      ["company", "100000", "163500"],
      ["sales", "60000", "16500"],
      ["expenses", "40000", "20000"],
    ]);
    expect(s.teams.map((x) => [x.key, x.planned?.toString(), x.actual.toString()])).toEqual([
      ["sales", "24000", "7000"],
      ["management", "12000", "4000"],
      ["operation", "12000", "1500"],
      ["partner", "12000", "4000"],
    ]);
    // The three actuals always add up to the sales; the teams add up to the Sales share.
    expect(s.shares.reduce((x, y) => x.plus(y.actual), dec(0)).eq(s.sales)).toBe(true);
    expect(s.teams.reduce((x, y) => x.plus(y.actual), dec(0)).eq(s.shares[1].actual)).toBe(true);

    const tables = payTables(p);
    expect(tables.find((x) => x.key === "split")!.rows).toEqual([
      ["Company", "50%", "100,000", "163,500", "LKR 63,500 more than planned"],
      ["Sales", "30%", "60,000", "16,500", "LKR 43,500 left"],
      ["Expenses", "20%", "40,000", "20,000", "LKR 20,000 left"],
    ]);
    expect(tables.find((x) => x.key === "split")!.total).toEqual(["Sales", "100%", "200,000", "200,000", ""]);
    expect(tables.find((x) => x.key === "split_teams")!.rows.map((r) => r[0])).toEqual([
      "Salesperson commission + incentive",
      "Management OR commission + incentive",
      "Operation commission + incentive",
      "Partner commission",
    ]);
    expect(tables.find((x) => x.key === "pay_management")!.columns[2].label).toBe("OR commission");
    // CSV and PDF carry the same tables.
    expect(
      (await tabReport(t.owner.actor, "finance", "performance", {}, NOW)).tables.map((x) => x.key).slice(0, 2),
    ).toEqual(["split", "split_teams"]);
  });

  it("E-77 shows actuals without a plan until the owner sets the split, and refuses a split that doesn't add up", async () => {
    const t = await team();
    await closedDeal(t.rep.id, "100000", "2026-11-05");
    await approved(t, { type: "commission", amount: "5000", reason: "November commission" });
    const p = await pay(t.f1.actor, {}, NOW);
    expect([p.split.set, p.split.teamsSet]).toEqual([false, false]);
    expect(p.split.shares.map((x) => [x.planned, x.actual.toString()])).toEqual([
      [null, "95000"],
      [null, "5000"],
      [null, "0"],
    ]);
    expect(payTables(p).find((x) => x.key === "split")!.rows[0]).toEqual(["Company", "—", "—", "95,000", "—"]);

    await expect(setSplit(t, { ...SPLIT, expensesPct: 10 })).rejects.toThrow(ValidationError);
    await expect(setSplit(t, { ...SPLIT, partnerPct: 30 })).rejects.toThrow(/four teams/);
    await expect(
      setSplit(t, { ...SPLIT, companyPct: 33.33, salesPct: 33.33, expensesPct: 33.34 }),
    ).resolves.toBeTruthy();
    await expect(
      setSplit(t, {
        companyPct: 0,
        salesPct: 0,
        expensesPct: 0,
        salesTeamPct: 0,
        managementPct: 0,
        operationPct: 0,
        partnerPct: 0,
      }),
    ).resolves.toBeTruthy();
    // Owner only: it decides how money is read.
    const row = await prisma.setting.findUnique({ where: { key: "finance.salesSplit" } });
    await expect(updateSetting(t.f1.actor, "finance.salesSplit", SPLIT, row!.version)).rejects.toThrow(ForbiddenError);
  });

  it("E-77 suggests the management OR commission on all sales of the month, less what is entered", async () => {
    const t = await team();
    await t.set({ commissionPct: 5, approvalLimit: 0, managementOrPct: 2 });
    const md = await employee("Director One", { department: "Management" });
    await closedDeal(t.rep.id, "200000", "2026-11-05");
    await closedDeal(t.owner.user.id, "50000", "2026-11-06");
    await entry(t, { employeeId: md.id, type: "commission", amount: "1000", reason: "Part of OR" });
    const p = await pay(t.f1.actor, {}, NOW);
    expect(
      p.managementOr && [
        p.managementOr.pct,
        p.managementOr.deals,
        p.managementOr.value.toString(),
        p.managementOr.suggested.toString(),
        p.managementOr.entered.toString(),
        p.managementOr.left.toString(),
      ],
    ).toEqual([2, 2, "250000", "5000", "1000", "4000"]);
    expect(
      payTables(p)
        .find((x) => x.key === "commission")!
        .rows.at(-1),
    ).toEqual(["Management team (OR 2%)", "2", "250,000", "5,000", "1,000", "4,000"]);
    // Nothing is paid by a suggestion.
    expect(p.teams[1].rows[0].commission.toString()).toBe("0");
  });

  it("E-77 reads a commission setting saved before the OR percentage existed", async () => {
    const t = await team();
    await prisma.setting.create({
      data: { key: "finance.staffPay", value: { commissionPct: 5, approvalLimit: 1000 } },
    });
    const r = await readSetting(prisma, "finance.staffPay");
    expect([r.invalid, r.value]).toEqual([
      false,
      { commissionPct: 5, managementOrPct: 0, operationPct: 0, approvalLimit: 1000 },
    ]);
    expect((await pay(t.f1.actor, {}, NOW)).managementOr).toBeNull();
  });
});

describe("16H approval", () => {
  it("bonuses and amounts above the limit need the CEO; the limit itself does not", () => {
    expect(needsOwner("bonus", dec(1), 1000)).toBe(true);
    expect(needsOwner("incentive", dec(1000), 1000)).toBe(false);
    expect(needsOwner("incentive", dec("1000.01"), 1000)).toBe(true);
    expect(needsOwner("commission", dec(-5000), 1000)).toBe(true);
    expect(needsOwner("commission", dec(1), 0)).toBe(true);
  });

  it("below the limit one Finance person who didn't make it is enough", async () => {
    const t = await team();
    await t.set({ commissionPct: 0, approvalLimit: 20000 });
    const e = await entry(t);
    expect(e.ownerRequired).toBe(false);
    await expect(approveStaffPayment(t.f1.actor, e.id, e.version, NOW)).rejects.toThrow("you made");
    expect(await approveStaffPayment(t.f2.actor, e.id, e.version, NOW)).toBe("approved");
  });

  it("with no limit set, every entry goes to Finance and then the CEO", async () => {
    const t = await team();
    const e = await entry(t);
    expect(await approveStaffPayment(t.f2.actor, e.id, e.version, NOW)).toBe("pending_owner");
    await expect(approveStaffPayment(t.f2.actor, e.id, e.version + 1, NOW)).rejects.toThrow("needs the CEO");
    expect(await approveStaffPayment(t.owner.actor, e.id, e.version + 1, NOW)).toBe("approved");
    const row = await current(e.id);
    expect([row.financeApprovedById, row.ownerApprovedById]).toEqual([t.f2.user.id, t.owner.user.id]);
  });

  it("an entry the CEO made still needs Finance, and then has both", async () => {
    const t = await team();
    const e = await createStaffPayment(
      t.owner.actor,
      { employeeId: t.nimal.id, type: "bonus", month: "2026-11", amount: "30000", reason: "Year-end bonus" },
      NOW,
    );
    await expect(approveStaffPayment(t.owner.actor, e.id, e.version, NOW)).rejects.toThrow(ForbiddenError);
    expect(await approveStaffPayment(t.f1.actor, e.id, e.version, NOW)).toBe("approved");
  });

  it("nobody approves or records their own pay", async () => {
    const t = await team();
    await t.set({ commissionPct: 0, approvalLimit: 1_000_000 });
    const me = await employee("Finance Two", { department: "Accounts", userId: t.f2.user.id, basic: "90000" });
    const e = await entry(t, { employeeId: me.id });
    await expect(approveStaffPayment(t.f2.actor, e.id, e.version, NOW)).rejects.toThrow("your own pay");
    await approveStaffPayment(t.owner.actor, e.id, e.version, NOW);
    await expect(
      markStaffPaymentPaid(t.f2.actor, e.id, { paidOn: "2026-11-27", via: "payroll", version: e.version + 1 }, NOW),
    ).rejects.toThrow("your own pay");
    expect((await auditEntries({ outcome: "denied", entityId: e.id })).every((a) => a.sensitivity === "hr")).toBe(true);
    expect(await auditEntries({ outcome: "denied", entityId: e.id })).toHaveLength(2);
  });

  it("refuses an entry nobody else could approve", async () => {
    const owner = await userWithActor(["owner"], { now: NOW });
    const e = await employee("Only One", { basic: "1000" });
    await expect(
      createStaffPayment(
        owner.actor,
        { employeeId: e.id, type: "bonus", month: "2026-11", amount: "10", reason: "Nobody else" },
        NOW,
      ),
    ).rejects.toThrow("Nobody else can approve");
  });

  it("the automation engine can neither approve nor pay (P-4)", async () => {
    const t = await team();
    const e = await entry(t);
    const robot = { kind: "system", job: "test" } as const;
    await expect(
      createStaffPayment(
        robot,
        { employeeId: t.nimal.id, type: "bonus", month: "2026-11", amount: "1", reason: "Robot" },
        NOW,
      ),
    ).rejects.toThrow(ForbiddenError);
    await expect(approveStaffPayment(robot, e.id, e.version, NOW)).rejects.toThrow(ForbiddenError);
    await approveStaffPayment(t.owner.actor, e.id, e.version, NOW);
    await expect(
      markStaffPaymentPaid(robot, e.id, { paidOn: "2026-11-27", via: "payout", version: e.version + 1 }, NOW),
    ).rejects.toThrow(ForbiddenError);
    expect(await status(e.id)).toBe("approved");
  });

  it("two people deciding at once: the second gets a conflict", async () => {
    const t = await team();
    const e = await entry(t);
    await approveStaffPayment(t.owner.actor, e.id, e.version, NOW);
    await expect(
      rejectStaffPayment(t.f2.actor, e.id, { reason: "Too late now", version: e.version }, NOW),
    ).rejects.toThrow(ValidationError);
    await expect(
      markStaffPaymentPaid(t.f2.actor, e.id, { paidOn: "2026-11-27", via: "payroll", version: e.version }, NOW),
    ).rejects.toThrow(ConflictError);
  });

  it("the maker may withdraw a waiting entry, others may not withdraw it for them without deciding", async () => {
    const t = await team();
    const e = await entry(t);
    await rejectStaffPayment(t.f1.actor, e.id, { reason: "Entered by mistake", version: e.version }, NOW);
    expect(await status(e.id)).toBe("rejected");
    expect(await auditEntries({ action: "staff_payment.withdraw" })).toHaveLength(1);
    expect(await prisma.task.count({ where: { relatedEntityId: e.id, status: { in: ["open", "in_progress"] } } })).toBe(
      0,
    );
  });
});

describe("16H paying", () => {
  it("only an approved entry can be recorded as paid, once, not in the future and not in a closed month", async () => {
    const t = await team();
    const waiting = await entry(t);
    await expect(
      markStaffPaymentPaid(
        t.f1.actor,
        waiting.id,
        { paidOn: "2026-11-27", via: "payroll", version: waiting.version },
        NOW,
      ),
    ).rejects.toThrow("Only an approved");
    const e = await approved(t, { reason: "Second target" });
    await expect(
      markStaffPaymentPaid(t.f1.actor, e.id, { paidOn: "2026-11-28", via: "payroll", version: e.version }, NOW),
    ).rejects.toThrow(ValidationError);
    await expect(
      markStaffPaymentPaid(t.f1.actor, e.id, { paidOn: "2026-11-27", via: "cash", version: e.version }, NOW),
    ).rejects.toThrow(ValidationError);
    await prisma.monthClose.create({ data: { period: "2026-10", status: "closed" } });
    await expect(
      markStaffPaymentPaid(t.f1.actor, e.id, { paidOn: "2026-10-30", via: "payroll", version: e.version }, NOW),
    ).rejects.toThrow("closed");
    await markStaffPaymentPaid(t.f1.actor, e.id, { paidOn: "2026-11-27", via: "payroll", version: e.version }, NOW);
    await expect(
      markStaffPaymentPaid(t.f1.actor, e.id, { paidOn: "2026-11-27", via: "payroll", version: e.version + 1 }, NOW),
    ).rejects.toThrow("Only an approved");
    expect(await status(e.id)).toBe("paid");
  });
});

describe("16H append-only", () => {
  it("a correction is a new entry that points at the old one and goes through approval itself", async () => {
    const t = await team();
    const e = await approved(t, { amount: "10000" });
    const c = await entry(t, { amount: "-4000", reason: "Counted twice", correctsId: e.id });
    expect(await status(c.id)).toBe("pending_finance");
    expect((await pay(t.f1.actor, {}, NOW)).teams[0].rows[0].incentive.toString()).toBe("10000");
    await approveStaffPayment(t.owner.actor, c.id, c.version, NOW);
    expect((await pay(t.f1.actor, {}, NOW)).teams[0].rows[0].incentive.toString()).toBe("6000");
    expect(decryptField((await current(e.id)).amountEncrypted)).toBe("10000.00");
  });

  it("refuses a correction that is too large, or for another person, type, month or a waiting entry", async () => {
    const t = await team();
    const e = await approved(t, { amount: "10000" });
    await expect(entry(t, { amount: "-10000.01", reason: "Too much back", correctsId: e.id })).rejects.toThrow(
      "larger than",
    );
    await expect(entry(t, { employeeId: t.yasas.id, amount: "-1", correctsId: e.id })).rejects.toThrow("same person");
    await expect(entry(t, { type: "bonus", amount: "-1", correctsId: e.id })).rejects.toThrow("same person");
    await expect(entry(t, { amount: "-1", reason: "No target entry" })).rejects.toThrow("above zero");
    const waiting = await entry(t, { reason: "Waiting one" });
    await expect(entry(t, { amount: "-1", correctsId: waiting.id })).rejects.toThrow("Only an approved");
  });

  it("the same entry can't be added twice, even at the same moment", async () => {
    const t = await team();
    const both = await Promise.allSettled([entry(t), entry(t)]);
    expect(both.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    await expect(entry(t)).rejects.toThrow("already exists");
  });

  it.each([
    [{ amount: "0" }],
    [{ amount: "abc" }],
    [{ amount: "10.999" }],
    [{ month: "2026-13" }],
    [{ month: "2026-12" }],
    [{ month: "2024-12" }],
    [{ reason: "x" }],
    [{ employeeId: "nobody" }],
    [{ type: "salary" as never }],
    [{ type: "promotion" as never }],
  ])("refuses %j", async (o) => {
    const t = await team();
    await expect(entry(t, o)).rejects.toThrow(ValidationError);
  });

  it("refuses an entry for a closed month", async () => {
    const t = await team();
    await prisma.monthClose.create({ data: { period: "2026-10", status: "closed" } });
    await expect(entry(t, { month: "2026-10" })).rejects.toThrow("closed");
  });
});

describe("16H privacy and access", () => {
  it("the Owner and Finance only — sales, HR, admin and a team lead are refused and audited", async () => {
    const t = await team();
    const others = [
      await userWithActor(["sales"], { now: NOW }),
      await userWithActor(["hr"], { now: NOW }),
      await userWithActor(["admin_ops"], { now: NOW }),
      await userWithActor(["project_team"], { now: NOW }),
    ];
    for (const o of others) {
      await expect(pay(o.actor, {}, NOW)).rejects.toThrow(ForbiddenError);
      await expect(
        createStaffPayment(
          o.actor,
          { employeeId: t.nimal.id, type: "bonus", month: "2026-11", amount: "1", reason: "Not allowed" },
          NOW,
        ),
      ).rejects.toThrow(ForbiddenError);
      await expect(exportTab(o.actor, "finance", "performance", {}, "csv", NOW)).rejects.toThrow(ForbiddenError);
    }
    const denied = await auditEntries({ action: "command.tab", outcome: "denied" });
    expect(denied).toHaveLength(12);
    expect(denied.every((d) => d.sensitivity === "hr")).toBe(true);
  });

  it("amounts are encrypted at rest and appear in no audit entry, task, notification or event", async () => {
    const t = await team();
    const e = await entry(t, { amount: "98765.43", type: "commission" });
    await approveStaffPayment(t.f2.actor, e.id, e.version, NOW);
    await approveStaffPayment(t.owner.actor, e.id, e.version + 1, NOW);
    await markStaffPaymentPaid(t.f1.actor, e.id, { paidOn: "2026-11-27", via: "payroll", version: e.version + 2 }, NOW);
    const stored = await prisma.staffPayment.findUniqueOrThrow({ where: { id: e.id } });
    expect(JSON.stringify(stored)).not.toContain("98765");
    const trail = [
      await prisma.auditLog.findMany(),
      await prisma.task.findMany(),
      await prisma.notification.findMany(),
      await prisma.domainEvent.findMany(),
    ];
    const text = JSON.stringify(trail, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
    expect(text).not.toContain("98765");
    // Tasks and notifications name nobody either.
    expect(JSON.stringify([trail[1], trail[2]])).not.toContain("Nimal Perera");
    const steps = (await auditEntries({ entityId: e.id })).map((a) => [a.action, a.sensitivity]);
    expect(steps).toEqual([
      ["staff_payment.create", "hr"],
      ["staff_payment.approve", "hr"],
      ["staff_payment.approve", "hr"],
      ["staff_payment.pay", "hr"],
    ]);
  });

  it("every view is an HR audit entry, and exports need a step-up and match the screen", async () => {
    const t = await team();
    await approved(t, { amount: "25000" });
    await pay(t.f1.actor, {}, NOW);
    expect((await auditEntries({ action: "command.finance.view" })).every((a) => a.sensitivity === "hr")).toBe(true);
    const csv = reportCsv(await tabReport(t.f1.actor, "finance", "performance", {}, NOW));
    expect(csv).toContain("Team total,60000,—,25000,—,—,85000,—");
    const pdf = await exportTab(t.f1.actor, "finance", "performance", {}, "pdf", NOW);
    expect(Buffer.from(pdf.base64, "base64").subarray(0, 5).toString()).toBe("%PDF-");
    expect((await auditEntries({ action: "export" })).map((a) => a.sensitivity)).toEqual(["hr"]);
  });

  it("works by month and says so for any other period", async () => {
    const t = await team();
    await expect(pay(t.f1.actor, { period: "2026-Q4" }, NOW)).rejects.toThrow("one month");
    await expect(pay(t.f1.actor, { period: "2026-13" }, NOW)).rejects.toThrow(ValidationError);
    expect((await pay(t.f1.actor, { period: "ytd" }, NOW)).month).toBe("2026-11");
  });
});
