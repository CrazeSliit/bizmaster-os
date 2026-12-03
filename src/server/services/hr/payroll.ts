/**
 * Payroll (HR-07, HR-S4, HR-S5, HR-S8).
 *
 *  draft (from approved compensation + allowances − no-pay leave, statutory
 *  calculations from the configurable tables) → HR review → Owner approval →
 *  Finance records the payment → payslips released → period locked.
 *
 *  • EPF employee/employer, ETF and APIT come from Settings and the APIT table —
 *    placeholders flagged "validate with the accountant" until confirmed
 *  • a salary change the Owner hasn't approved is not applied; the run warns (HR-S4)
 *  • approval raises the payroll expenses, so "Payroll payment due" shows in the
 *    cash flow and Finance gets a payment task on pay day (HR-S5)
 *  • payslip figures are encrypted at rest; employees see their own, in the app
 */
import type { Prisma } from "@prisma/client";
import { prisma, type Tx } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { emitEvent } from "@/server/events/outbox";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { requireArea, requireHuman, requireStepUp } from "@/server/policies/access";
import type { Actor, UserActor } from "@/server/policies/actor";
import { decryptField, encryptField } from "@/server/security/crypto";
import { requestApproval } from "@/server/services/approvals";
import { requireSensitiveExport } from "@/server/services/audit-query";
import { loadCalendar } from "@/server/services/calendar";
import { allocateNumber } from "@/server/services/numbering";
import { getSetting } from "@/server/services/settings";
import { closeTasksFor, createSystemTask, endOfDay } from "@/server/services/tasks";
import { currentCompensation, readPay } from "@/server/services/hr/compensation";
import { canSeeSalary, myEmployee } from "@/server/services/hr/employees";
import { toCsv } from "@/lib/csv";
import { dec, roundMoney } from "@/lib/money";
import { dateOnly, periodFromKey } from "@/lib/periods";
import { addDaysToKey, countWorkingDays, shiftDueDate } from "@/lib/workdays";

const ENTITY = "PayrollRun";

export interface PayslipData {
  empNo: string;
  name: string;
  period: string;
  basic: string;
  allowance: string;
  workingDays: number;
  noPayDays: string;
  noPayDeduction: string;
  gross: string;
  epfEmployee: string;
  epfEmployer: string;
  etf: string;
  apit: string;
  net: string;
}

export interface PayrollTotals {
  employees: number;
  gross: string;
  net: string;
  epfEmployee: string;
  epfEmployer: string;
  etf: string;
  apit: string;
  employerCost: string;
}

/** Progressive monthly APIT from the bracket table. */
export function apitFor(
  gross: Prisma.Decimal,
  brackets: { fromMonthly: Prisma.Decimal; toMonthly: Prisma.Decimal | null; ratePct: Prisma.Decimal }[],
): Prisma.Decimal {
  let tax = dec(0);
  for (const b of brackets) {
    if (gross.lte(b.fromMonthly)) continue;
    const top = b.toMonthly && gross.gt(b.toMonthly) ? b.toMonthly : gross;
    tax = tax.plus(top.minus(b.fromMonthly).times(b.ratePct).dividedBy(100));
  }
  return roundMoney(tax);
}

async function hrFull(actor: Actor, action: string, entityId?: string) {
  const ctx = { action, entityType: ENTITY, entityId, sensitivity: "hr" as const };
  const user = await requireHuman(actor, ctx);
  await requireArea(actor, "hr", "full", ctx);
  return user;
}

function monthBounds(period: string) {
  const p = periodFromKey(period);
  if (p.kind !== "month") throw new ValidationError("Use YYYY-MM.");
  return { p, fromKey: p.fromKey, lastKey: addDaysToKey(p.toKey, -1) };
}

/** Compute every payslip for a month (no writes). */
async function compute(db: Tx | typeof prisma, period: string) {
  const { fromKey, lastKey } = monthBounds(period);
  const cal = await loadCalendar(db);
  const workingDays = countWorkingDays(fromKey, lastKey, cal);
  const [stat, brackets] = await Promise.all([
    getSetting(db, "hr.statutory"),
    db.apitBracket.findMany({ orderBy: { sortOrder: "asc" } }),
  ]);
  const employees = await db.employee.findMany({
    where: {
      status: { not: "candidate" },
      joinDate: { lte: dateOnly(lastKey) },
      OR: [{ exitDate: null }, { exitDate: { gte: dateOnly(fromKey) } }],
    },
    orderBy: { empNo: "asc" },
  });
  const warnings: string[] = [];
  if (!stat.verifiedWithAccountant)
    warnings.push("EPF / ETF rates are placeholders — validate them with the accountant (Settings).");
  if (brackets.some((b) => !b.verified))
    warnings.push("The APIT table is a placeholder — validate it with the accountant.");
  const slips: { employeeId: string; data: PayslipData }[] = [];
  for (const e of employees) {
    const comp = await currentCompensation(db, e.id, dateOnly(lastKey));
    const pending = await db.compensation.count({
      where: { employeeId: e.id, status: "pending_approval", effectiveFrom: { lte: dateOnly(lastKey) } },
    });
    if (pending)
      warnings.push(
        `${e.empNo} ${e.fullName}: a salary change is waiting for the Owner's approval — not applied (HR-S4).`,
      );
    if (!comp) {
      warnings.push(`${e.empNo} ${e.fullName}: no approved salary — left out of this run.`);
      continue;
    }
    const pay = readPay(comp);
    const basic = dec(pay.basic);
    const allowance = dec(pay.allowance);
    const noPayRequests = await db.leaveRequest.findMany({
      where: {
        employeeId: e.id,
        status: "approved",
        noPay: true,
        startDate: { lte: dateOnly(lastKey) },
        endDate: { gte: dateOnly(fromKey) },
      },
    });
    let noPayDays = 0;
    for (const r of noPayRequests) {
      const s = r.startDate.toISOString().slice(0, 10) < fromKey ? fromKey : r.startDate.toISOString().slice(0, 10);
      const t = r.endDate.toISOString().slice(0, 10) > lastKey ? lastKey : r.endDate.toISOString().slice(0, 10);
      noPayDays += r.halfDay !== "none" ? 0.5 : countWorkingDays(s, t, cal);
    }
    const noPayDeduction = workingDays ? roundMoney(basic.dividedBy(workingDays).times(noPayDays)) : dec(0);
    const epfBase = basic.minus(noPayDeduction);
    const gross = roundMoney(basic.plus(allowance).minus(noPayDeduction));
    const epfEmployee = roundMoney(epfBase.times(stat.epfEmployeePct).dividedBy(100));
    const epfEmployer = roundMoney(epfBase.times(stat.epfEmployerPct).dividedBy(100));
    const etf = roundMoney(epfBase.times(stat.etfPct).dividedBy(100));
    const apit = apitFor(gross, brackets);
    const net = roundMoney(gross.minus(epfEmployee).minus(apit));
    slips.push({
      employeeId: e.id,
      data: {
        empNo: e.empNo,
        name: e.fullName,
        period,
        basic: basic.toFixed(2),
        allowance: allowance.toFixed(2),
        workingDays,
        noPayDays: String(noPayDays),
        noPayDeduction: noPayDeduction.toFixed(2),
        gross: gross.toFixed(2),
        epfEmployee: epfEmployee.toFixed(2),
        epfEmployer: epfEmployer.toFixed(2),
        etf: etf.toFixed(2),
        apit: apit.toFixed(2),
        net: net.toFixed(2),
      },
    });
  }
  const sum = (k: keyof PayslipData) => slips.reduce((t, s) => t.plus(s.data[k] as string), dec(0));
  const totals: PayrollTotals = {
    employees: slips.length,
    gross: sum("gross").toFixed(2),
    net: sum("net").toFixed(2),
    epfEmployee: sum("epfEmployee").toFixed(2),
    epfEmployer: sum("epfEmployer").toFixed(2),
    etf: sum("etf").toFixed(2),
    apit: sum("apit").toFixed(2),
    employerCost: sum("gross").plus(sum("epfEmployer")).plus(sum("etf")).toFixed(2),
  };
  return { slips, totals, warnings };
}

/** Create (or recompute) the draft for a month. */
export async function prepareRun(actor: Actor, period: string) {
  const user = await hrFull(actor, "payroll.prepare", period);
  const existing = await prisma.payrollRun.findUnique({ where: { period } });
  if (existing && !["draft", "review"].includes(existing.status))
    throw new ValidationError(`The ${period} payroll is ${existing.status} — it can't be recalculated.`);
  if (existing?.status === "review")
    throw new ValidationError("This run is waiting for the Owner — withdraw the approval request to change it.");
  return prisma.$transaction(async (tx) => {
    const { slips, totals, warnings } = await compute(tx, period);
    const run = existing
      ? await tx.payrollRun.update({
          where: { id: existing.id },
          data: { totalsEncrypted: encryptField(JSON.stringify(totals)), warnings, version: { increment: 1 } },
        })
      : await tx.payrollRun.create({
          data: { period, totalsEncrypted: encryptField(JSON.stringify(totals)), warnings, createdById: user.userId },
        });
    await tx.payslip.deleteMany({ where: { payrollRunId: run.id } });
    await tx.payslip.createMany({
      data: slips.map((s) => ({
        payrollRunId: run.id,
        employeeId: s.employeeId,
        dataEncrypted: encryptField(JSON.stringify(s.data)),
      })),
    });
    await writeAudit(tx, {
      actor,
      action: existing ? "payroll.recalculate" : "payroll.prepare",
      entityType: ENTITY,
      entityId: run.id,
      sensitivity: "hr",
      meta: { period, employees: totals.employees, warnings: warnings.length },
    });
    return { run, totals, warnings };
  });
}

export async function markValidated(actor: Actor, runId: string, validated: boolean) {
  const user = await requireHuman(actor, {
    action: "payroll.validate",
    entityType: ENTITY,
    entityId: runId,
    sensitivity: "hr",
  });
  if (!user.isOwner && user.access.hr !== "full" && !user.roleKeys.includes("finance")) throw new ForbiddenError();
  return prisma.$transaction(async (tx) => {
    const r = await tx.payrollRun.update({
      where: { id: runId },
      data: {
        validatedWithAccountant: validated,
        validatedAt: validated ? new Date() : null,
        validatedById: validated ? user.userId : null,
      },
    });
    await writeAudit(tx, {
      actor,
      action: "payroll.validate",
      entityType: ENTITY,
      entityId: runId,
      sensitivity: "hr",
      meta: { validated },
    });
    return r;
  });
}

/** HR review done → the Owner approves (never automated). */
export async function submitRun(actor: Actor, runId: string, version: number, now: Date = new Date()) {
  await hrFull(actor, "payroll.submit", runId);
  const run = await prisma.payrollRun.findUnique({ where: { id: runId } });
  if (!run) throw new NotFoundError("Payroll run not found.");
  if (run.status !== "draft") throw new ValidationError(`This run is ${run.status}.`);
  const totals = JSON.parse(decryptField(run.totalsEncrypted!)) as PayrollTotals;
  if (totals.employees === 0) throw new ValidationError("Nobody is paid in this run — add approved salaries first.");
  const res = await prisma.payrollRun.updateMany({
    where: { id: runId, version, status: "draft" },
    data: { status: "review", version: { increment: 1 } },
  });
  if (res.count === 0) throw new ConflictError();
  const approval = await requestApproval(
    actor,
    {
      type: "payroll_run",
      subjectType: ENTITY,
      subjectId: runId,
      title: `Payroll ${run.period}: ${totals.employees} employee${totals.employees === 1 ? "" : "s"}`,
      reason: `Net pay LKR ${totals.net}; employer cost LKR ${totals.employerCost}.${run.validatedWithAccountant ? " Validated with the accountant." : " Not yet validated with the accountant."}`,
      amount: totals.employerCost,
      currency: "LKR",
      fxRate: "1",
    },
    now,
  );
  await prisma.$transaction(async (tx) => {
    await tx.payrollRun.update({ where: { id: runId }, data: { approvalRequestId: approval.id } });
    await writeAudit(tx, {
      actor,
      action: "payroll.submit",
      entityType: ENTITY,
      entityId: runId,
      sensitivity: "hr",
      meta: { approvalId: approval.id },
    });
  });
  return approval;
}

/** Approval outcome: approved → payroll expenses due on pay day (HR-S5); rejected → back to draft. */
export async function applyPayrollDecision(tx: Tx, runId: string, approved: boolean, now: Date) {
  const run = await tx.payrollRun.findUnique({ where: { id: runId } });
  if (!run || run.status !== "review") return;
  if (!approved) {
    await tx.payrollRun.update({
      where: { id: runId },
      data: { status: "draft", approvalRequestId: null, version: { increment: 1 } },
    });
    return;
  }
  const totals = JSON.parse(decryptField(run.totalsEncrypted!)) as PayrollTotals;
  const [settings, cal, salaries, statutory, finance] = await Promise.all([
    getSetting(tx, "hr.payroll"),
    loadCalendar(tx),
    tx.expenseCategory.findUniqueOrThrow({ where: { key: "salaries" } }),
    tx.expenseCategory.findUniqueOrThrow({ where: { key: "statutory" } }),
    tx.user.findFirst({
      where: { status: "active", roles: { some: { role: { key: "finance" } } } },
      orderBy: { createdAt: "asc" },
    }),
  ]);
  const owner = await tx.user.findFirst({
    where: { status: "active", roles: { some: { role: { key: "owner" } } } },
    orderBy: { createdAt: "asc" },
  });
  const responsible = finance?.id ?? owner!.id;
  const payKey = shiftDueDate(`${run.period}-${String(settings.payDay).padStart(2, "0")}`, "payment", cal);
  const dueAt = endOfDay(payKey, cal);
  const lines = [
    {
      category: salaries.id,
      payee: "Employees (net salaries)",
      description: `Net salaries ${run.period}`,
      amount: totals.net,
    },
    {
      category: statutory.id,
      payee: "EPF / ETF (Central Bank, ETF Board)",
      description: `EPF (employee + employer) and ETF ${run.period}`,
      amount: dec(totals.epfEmployee).plus(totals.epfEmployer).plus(totals.etf).toFixed(2),
    },
    {
      category: statutory.id,
      payee: "Inland Revenue (APIT)",
      description: `APIT withheld ${run.period}`,
      amount: totals.apit,
    },
  ].filter((l) => dec(l.amount).gt(0));
  for (const l of lines) {
    const number = await allocateNumber(tx, "EXP", now);
    const e = await tx.expense.create({
      data: {
        number,
        date: dateOnly(payKey),
        categoryId: l.category,
        payeeName: l.payee,
        description: l.description,
        amount: dec(l.amount),
        baseAmount: dec(l.amount),
        paymentMethod: "bank",
        responsibleUserId: responsible,
        type: "payroll",
        status: "approved",
        approvedVia: "payroll_run",
        approvedAt: now,
        payrollRunId: runId,
        nextAction: `Pay: ${l.description}`,
        nextActionDueAt: dueAt,
      },
    });
    await createSystemTask(tx, {
      sourceKey: `payroll:${runId}:pay:${e.id}`,
      source: "payroll",
      title: `Payroll payment due ${payKey}: ${l.description}`,
      ownerId: responsible,
      dueAt,
      priority: "high",
      relatedEntityType: "Expense",
      relatedEntityId: e.id,
      link: `/hr/payroll?period=${run.period}`,
    });
  }
  await tx.payrollRun.update({
    where: { id: runId },
    data: { status: "approved", approvedAt: now, version: { increment: 1 } },
  });
  await writeAudit(tx, {
    actor: null,
    action: "payroll.approved",
    entityType: ENTITY,
    entityId: runId,
    sensitivity: "hr",
    meta: { payDay: payKey },
  });
  await emitEvent(tx, {
    type: "payroll.approved",
    entityType: ENTITY,
    entityId: runId,
    actor: null,
    payload: { period: run.period },
  });
}

/** Finance records that salaries were paid (human, step-up) → payslips released, period locked. */
export async function markPayrollPaid(actor: Actor, runId: string, paidOn: string, now: Date = new Date()) {
  const ctx = { action: "payroll.paid", entityType: ENTITY, entityId: runId, sensitivity: "hr" as const };
  const user = await requireHuman(actor, ctx);
  if (!user.isOwner && !user.roleKeys.includes("finance"))
    throw new ForbiddenError("Finance records the payroll payment.");
  requireStepUp(user, now);
  const run = await prisma.payrollRun.findUnique({ where: { id: runId } });
  if (!run) throw new NotFoundError("Payroll run not found.");
  if (run.status !== "approved")
    throw new ValidationError(
      run.status === "review" ? "The Owner hasn't approved this run yet." : `This run is ${run.status}.`,
    );
  if (!/^\d{4}-\d{2}-\d{2}$/.test(paidOn)) throw new ValidationError("Enter the payment date.", { paidOn: "Invalid" });
  return prisma.$transaction(async (tx) => {
    const expenses = await tx.expense.findMany({ where: { payrollRunId: runId, status: "approved" } });
    for (const e of expenses) {
      await tx.expense.update({
        where: { id: e.id },
        data: {
          status: "paid",
          paidAt: new Date(`${paidOn}T12:00:00+05:30`),
          paidById: user.userId,
          nextAction: null,
          nextActionDueAt: null,
          version: { increment: 1 },
        },
      });
      await closeTasksFor(tx, "Expense", e.id, "done", now);
    }
    const r = await tx.payrollRun.update({
      where: { id: runId },
      data: { status: "locked", paidAt: now, paidById: user.userId, lockedAt: now, version: { increment: 1 } },
    });
    await writeAudit(tx, {
      actor,
      action: "payroll.paid",
      entityType: ENTITY,
      entityId: runId,
      sensitivity: "hr",
      meta: { paidOn, expenses: expenses.length },
    });
    return r;
  });
}

// ─── Reading ─────────────────────────────────────────────────────────────────

function assertPayrollReader(user: UserActor) {
  if (!canSeeSalary(user)) throw new ForbiddenError("Payroll is visible to HR, Finance and the Owner only.");
}

export async function getRun(actor: Actor, period: string) {
  const user = await requireHuman(actor, {
    action: "payroll.view",
    entityType: ENTITY,
    entityId: period,
    sensitivity: "hr",
  });
  if (!canSeeSalary(user)) {
    await writeAudit(prisma, {
      actor,
      action: "payroll.view",
      entityType: ENTITY,
      entityId: period,
      outcome: "denied",
      sensitivity: "hr",
    });
    throw new ForbiddenError("Payroll is visible to HR, Finance and the Owner only.");
  }
  const run = await prisma.payrollRun.findUnique({ where: { period }, include: { payslips: true } });
  const history = await prisma.payrollRun.findMany({
    orderBy: { period: "desc" },
    take: 12,
    select: { id: true, period: true, status: true },
  });
  if (!run) return { run: null, totals: null, slips: [], history, approval: null };
  const approval = run.approvalRequestId
    ? await prisma.approvalRequest.findUnique({ where: { id: run.approvalRequestId } })
    : null;
  await writeAudit(prisma, { actor, action: "payroll.view", entityType: ENTITY, entityId: run.id, sensitivity: "hr" });
  return {
    run,
    totals: run.totalsEncrypted ? (JSON.parse(decryptField(run.totalsEncrypted)) as PayrollTotals) : null,
    slips: run.payslips.map((s) => ({
      id: s.id,
      employeeId: s.employeeId,
      ...(JSON.parse(decryptField(s.dataEncrypted)) as PayslipData),
    })),
    history,
    approval,
  };
}

/** Self-service: my payslips, once the run is paid. */
export async function myPayslips(actor: Actor) {
  const user = await requireHuman(actor, { action: "payslip.list", entityType: "Payslip" });
  const me = await myEmployee(user);
  if (!me) return [];
  const rows = await prisma.payslip.findMany({
    where: { employeeId: me.id, run: { status: { in: ["paid", "locked"] } } },
    include: { run: { select: { period: true } } },
    orderBy: { createdAt: "desc" },
    take: 24,
  });
  return rows.map((r) => ({
    ...(JSON.parse(decryptField(r.dataEncrypted)) as PayslipData),
    id: r.id,
    period: r.run.period,
  }));
}

export async function getPayslip(actor: Actor, payslipId: string) {
  const user = await requireHuman(actor, {
    action: "payslip.view",
    entityType: "Payslip",
    entityId: payslipId,
    sensitivity: "hr",
  });
  const slip = await prisma.payslip.findUnique({
    where: { id: payslipId },
    include: { run: true, employee: { select: { userId: true } } },
  });
  if (!slip) throw new NotFoundError("Payslip not found.");
  const own = slip.employee.userId === user.userId;
  if (!own && !canSeeSalary(user)) {
    await writeAudit(prisma, {
      actor,
      action: "payslip.view",
      entityType: "Payslip",
      entityId: payslipId,
      outcome: "denied",
      sensitivity: "hr",
    });
    throw new ForbiddenError();
  }
  if (own && !["paid", "locked"].includes(slip.run.status))
    throw new ForbiddenError("Your payslip is available once salaries are paid.");
  await writeAudit(prisma, {
    actor,
    action: "payslip.view",
    entityType: "Payslip",
    entityId: payslipId,
    sensitivity: "hr",
  });
  return JSON.parse(decryptField(slip.dataEncrypted)) as PayslipData;
}

/** Bank transfer file and EPF/ETF schedule — sensitive exports (step-up, Owner-only audit). */
export async function exportPayroll(actor: Actor, runId: string, kind: "bank" | "epf", now: Date = new Date()) {
  const user = await requireHuman(actor, {
    action: "payroll.export",
    entityType: ENTITY,
    entityId: runId,
    sensitivity: "hr",
  });
  assertPayrollReader(user);
  const run = await prisma.payrollRun.findUnique({
    where: { id: runId },
    include: { payslips: { include: { employee: true } } },
  });
  if (!run) throw new NotFoundError("Payroll run not found.");
  if (!["approved", "paid", "locked"].includes(run.status))
    throw new ValidationError("Export after the Owner approves the run.");
  await requireSensitiveExport(
    actor,
    {
      entityType: "PayrollRun",
      description: `${kind} ${run.period}`,
      rowCount: run.payslips.length,
      sensitivity: "hr",
    },
    now,
  );
  const rows = run.payslips.map((s) => ({
    e: s.employee,
    d: JSON.parse(decryptField(s.dataEncrypted)) as PayslipData,
  }));
  if (kind === "bank") {
    return {
      fileName: `${run.period}_payroll_bank_transfer.csv`,
      csv: toCsv(
        ["emp_no", "name", "bank_details", "net_pay_lkr"],
        rows.map(({ e, d }) => [d.empNo, d.name, e.bankEncrypted ? decryptField(e.bankEncrypted) : "", d.net]),
      ),
    };
  }
  return {
    fileName: `${run.period}_epf_etf_schedule.csv`,
    csv: toCsv(
      ["emp_no", "name", "nic", "epf_base_lkr", "epf_employee", "epf_employer", "etf"],
      rows.map(({ e, d }) => [
        d.empNo,
        d.name,
        e.nicEncrypted ? decryptField(e.nicEncrypted) : "",
        dec(d.basic).minus(d.noPayDeduction).toFixed(2),
        d.epfEmployee,
        d.epfEmployer,
        d.etf,
      ]),
    ),
  };
}
