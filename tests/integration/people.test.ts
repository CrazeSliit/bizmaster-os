/** Ch.07 People, assets & vendors: HR-S1, S3..S10 + HR-05/06/07/08 and AST-01/02. */
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { ForbiddenError, ValidationError } from "@/server/errors";
import { dispatchPendingEvents } from "@/server/events/dispatcher";
import { decideApproval } from "@/server/services/approvals";
import {
  createEmployee,
  getEmployee,
  listEmployees,
  revealSensitive,
  setExitDate,
} from "@/server/services/hr/employees";
import { proposeSalary, salaryHistory } from "@/server/services/hr/compensation";
import { decideLeave, requestLeave } from "@/server/services/hr/leave";
import { importAttendanceCsv } from "@/server/services/hr/attendance";
import {
  apitFor,
  exportPayroll,
  getRun,
  markPayrollPaid,
  myPayslips,
  prepareRun,
  submitRun,
} from "@/server/services/hr/payroll";
import {
  completeItem,
  completeOffboarding,
  offboardingView,
  reassignOwnership,
  runExitAccessRevocation,
} from "@/server/services/hr/offboarding";
import { moveCandidate, addCandidate, openRole } from "@/server/services/hr/talent";
import { assignAsset, registerAsset, reportLoss, returnAsset } from "@/server/services/assets";
import { runRenewalReminders } from "@/server/services/renewals";
import { dec } from "@/lib/money";
import { actorFor, resetDb, userWithActor } from "./helpers";

beforeEach(resetDb);

const at = (local: string) => new Date(`${local}+05:30`);
const settle = () => dispatchPendingEvents({ now: new Date(Date.now() + 1000) });

async function team() {
  const owner = await userWithActor(["owner"]);
  const hr = await userWithActor(["hr"]);
  const finance = await userWithActor(["finance"]);
  const admin = await userWithActor(["admin_ops"]);
  const sales = await userWithActor(["sales"]);
  return { owner, hr, finance, admin, sales };
}

async function hire(
  hrActor: Parameters<typeof createEmployee>[0],
  over: Partial<Parameters<typeof createEmployee>[1]> = {},
) {
  return createEmployee(
    hrActor,
    {
      fullName: "Kasun Fernando",
      jobTitle: "Developer",
      department: "Delivery",
      joinDate: "2026-12-07",
      probationEndDate: "2027-06-07",
      nic: "199512345678",
      dob: "1995-04-10",
      bank: "BOC 0001234567",
      ...over,
    },
    at("2026-12-01T10:00:00"),
  );
}

/** An approved salary, as the Owner would leave it. */
async function salary(
  t: Awaited<ReturnType<typeof team>>,
  employeeId: string,
  basic: string,
  allowance = "0",
  from = "2026-12-01",
) {
  const c = await proposeSalary(t.hr.actor, employeeId, {
    basic,
    allowance,
    effectiveFrom: from,
    reason: "Offer letter salary",
  });
  const a = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: c.approvalRequestId! } });
  expect(a.ownerId).toBe(t.owner.user.id);
  await decideApproval(await actorFor(t.owner.user.id), a.id, { decision: "approve", version: a.version });
  await settle();
}

describe("HR-S1 new hire → onboarding checklist with owners and due dates", () => {
  it("creates before-day-1 / day-1 / week-1 tasks and queues the HR folder", async () => {
    const t = await team();
    const e = await hire(t.hr.actor);
    expect(e.empNo).toBe("EMP-2026-0001");
    const tasks = await prisma.task.findMany({
      where: { relatedEntityType: "Employee", relatedEntityId: e.id },
      orderBy: { dueAt: "asc" },
    });
    expect(tasks.length).toBe(9);
    expect(tasks.find((x) => x.sourceKey?.endsWith(":account"))?.ownerId).toBe(t.admin.user.id);
    expect(tasks.find((x) => x.sourceKey?.endsWith(":documents"))?.notes).toBe("Before day 1");
    const before = tasks.find((x) => x.sourceKey?.endsWith(":documents"))!;
    expect(before.dueAt!.getTime()).toBeLessThan(at("2026-12-07T00:00:00").getTime());
    expect(
      await prisma.documentLink.count({ where: { linkedEntityId: e.id, docType: "folder", syncStatus: "queued" } }),
    ).toBe(1);
    expect(await prisma.leaveBalance.count({ where: { employeeId: e.id } })).toBeGreaterThan(0);
  });
});

describe("HR-S10 / HR-S8 sensitive fields", () => {
  it("NIC is encrypted and masked until an audited reveal; salary is refused to Sales", async () => {
    const t = await team();
    const e = await hire(t.hr.actor);
    const raw = await prisma.employee.findUniqueOrThrow({ where: { id: e.id } });
    expect(raw.nicEncrypted).not.toContain("199512345678");
    const view = await getEmployee(t.hr.actor, e.id);
    expect(view.sensitive.nic).toBe("•••••• (hidden)");
    expect(JSON.stringify(view)).not.toContain("199512345678");
    expect(await revealSensitive(t.hr.actor, e.id, "nic")).toBe("199512345678");
    expect(
      await prisma.auditLog.count({ where: { action: "employee.reveal", entityId: e.id, sensitivity: "hr" } }),
    ).toBe(1);
    await salary(t, e.id, "200000", "25000");
    expect((await salaryHistory(t.finance.actor, e.id))[0]).toMatchObject({
      basic: "200000",
      allowance: "25000",
      status: "approved",
    });
    await expect(salaryHistory(t.sales.actor, e.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(getEmployee(t.sales.actor, e.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(listEmployees(t.sales.actor)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(getRun(t.sales.actor, "2026-12")).rejects.toBeInstanceOf(ForbiddenError);
    expect(await prisma.auditLog.count({ where: { action: "salary.view", outcome: "denied" } })).toBe(1);
  });
});

describe("HR-05 / HR-S3 leave", () => {
  it("counts working days only, refuses overlaps, and over the balance only as no-pay", async () => {
    const t = await team();
    const mgr = await hire(t.hr.actor, { fullName: "Nirosha Silva", userId: t.admin.user.id });
    const staff = await userWithActor(["project_team"]);
    const e = await hire(t.hr.actor, { userId: staff.user.id, managerId: mgr.id });
    const annual = await prisma.leaveType.findUniqueOrThrow({ where: { key: "annual" } });
    // Fri 11 Dec → Mon 14 Dec 2026 = 2 working days.
    const { request } = await requestLeave(staff.actor, {
      leaveTypeId: annual.id,
      startDate: "2026-12-11",
      endDate: "2026-12-14",
    });
    expect(request.days.toString()).toBe("2");
    expect(request.approverId).toBe(t.admin.user.id);
    await expect(
      requestLeave(staff.actor, { leaveTypeId: annual.id, startDate: "2026-12-14", endDate: "2026-12-15" }),
    ).rejects.toThrow(/overlaps/);
    await expect(
      decideLeave(staff.actor, request.id, { decision: "approve", version: request.version }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await decideLeave(t.admin.actor, request.id, { decision: "approve", version: request.version });
    expect(
      (
        await prisma.leaveBalance.findFirstOrThrow({ where: { employeeId: e.id, leaveTypeId: annual.id } })
      ).taken.toString(),
    ).toBe("2");
    await expect(
      requestLeave(staff.actor, { leaveTypeId: annual.id, startDate: "2027-01-04", endDate: "2027-01-29" }),
    ).rejects.toThrow(/no-pay/);
    // Use up the balance: 1 day left of 14.
    await prisma.leaveBalance.updateMany({
      where: { employeeId: e.id, leaveTypeId: annual.id, year: 2026 },
      data: { taken: 13 },
    });
    await expect(
      requestLeave(staff.actor, { leaveTypeId: annual.id, startDate: "2026-12-28", endDate: "2026-12-29" }),
    ).rejects.toThrow(/Only 1 day/);
    const r = await requestLeave(staff.actor, {
      leaveTypeId: annual.id,
      startDate: "2026-12-28",
      endDate: "2026-12-29",
      acceptNoPay: true,
    });
    expect(r.request.noPay).toBe(true);
    expect(r.warning).toContain("no-pay");
  });

  it("HR-06 attendance import flags late arrivals and rejects the whole file on a bad row", async () => {
    const t = await team();
    const e = await hire(t.hr.actor);
    const bad = await importAttendanceCsv(
      t.hr.actor,
      "emp_no,date,check_in,check_out\nEMP-2026-0001,2026-12-07,08:20,17:30\nEMP-9999,2026-12-07,08:30,17:30",
    );
    expect(bad.imported).toBe(0);
    expect(bad.errors[0].line).toBe(3);
    const ok = await importAttendanceCsv(
      t.hr.actor,
      `emp_no,date,check_in,check_out\n${e.empNo},2026-12-07,08:20,17:30\n${e.empNo},2026-12-08,09:10,17:30`,
    );
    expect(ok.imported).toBe(2);
    expect(
      (await prisma.attendance.findMany({ where: { employeeId: e.id }, orderBy: { date: "asc" } })).map(
        (a) => a.status,
      ),
    ).toEqual(["present", "late"]);
  });
});

describe("HR-07 / HR-S4 / HR-S5 payroll", () => {
  it("APIT is progressive over the bracket table", async () => {
    const brackets = await prisma.apitBracket.findMany({ orderBy: { sortOrder: "asc" } });
    expect(apitFor(dec("100000"), brackets).toString()).toBe("0");
    // 6% of the part between 150,000 and 200,000.
    expect(apitFor(dec("200000"), brackets).toString()).toBe("3000");
  });

  it("uses approved salaries only, deducts no-pay leave, needs the Owner, then Finance pays and the period locks", async () => {
    const t = await team();
    const staff = await userWithActor(["project_team"]);
    const e = await hire(t.hr.actor, { userId: staff.user.id, joinDate: "2026-11-01" });
    await salary(t, e.id, "200000", "20000", "2026-11-01");
    // A raise the Owner has not approved yet (HR-S4).
    await proposeSalary(t.hr.actor, e.id, {
      basic: "260000",
      allowance: "20000",
      effectiveFrom: "2026-12-01",
      reason: "Annual increment",
    });
    const unpaid = await prisma.leaveType.findUniqueOrThrow({ where: { key: "no_pay" } });
    const lr = await requestLeave(t.hr.actor, {
      employeeId: e.id,
      leaveTypeId: unpaid.id,
      startDate: "2026-12-14",
      endDate: "2026-12-14",
    });
    await decideLeave(t.owner.actor, lr.request.id, { decision: "approve", version: lr.request.version });
    const { totals, warnings } = await prepareRun(t.hr.actor, "2026-12");
    expect(warnings.some((w) => w.includes("waiting for the Owner"))).toBe(true);
    expect(warnings.some((w) => w.includes("accountant"))).toBe(true);
    const run = await getRun(t.hr.actor, "2026-12");
    const slip = run.slips[0];
    expect(slip.basic).toBe("200000.00");
    expect(Number(slip.noPayDays)).toBe(1);
    // December 2026 has 21 working days in the seed calendar → 200000 / 21.
    expect(slip.noPayDeduction).toBe(dec(200000).dividedBy(slip.workingDays).toDecimalPlaces(2).toFixed(2));
    expect(slip.epfEmployee).toBe(
      dec(slip.basic).minus(slip.noPayDeduction).times(8).dividedBy(100).toDecimalPlaces(2).toFixed(2),
    );
    expect(totals.employees).toBe(1);
    const approval = await submitRun(t.hr.actor, run.run!.id, run.run!.version);
    expect(approval.ownerId).toBe(t.owner.user.id);
    await expect(markPayrollPaid(t.finance.actor, run.run!.id, "2026-12-24")).rejects.toThrow(/hasn't approved/);
    await decideApproval(await actorFor(t.owner.user.id), approval.id, {
      decision: "approve",
      version: approval.version,
    });
    await settle();
    // HR-S5: payroll expenses due on pay day, with a payment task for Finance.
    const expenses = await prisma.expense.findMany({ where: { payrollRunId: run.run!.id } });
    expect(expenses.length).toBeGreaterThanOrEqual(2);
    expect(expenses.every((x) => x.status === "approved" && x.type === "payroll")).toBe(true);
    expect(expenses[0].date.toISOString().slice(0, 10)).toBe("2026-12-24");
    expect(
      await prisma.task.count({
        where: { sourceKey: { startsWith: `payroll:${run.run!.id}:pay:` }, ownerId: t.finance.user.id },
      }),
    ).toBe(expenses.length);
    expect(await myPayslips(staff.actor)).toHaveLength(0);
    const bank = await exportPayroll(t.finance.actor, run.run!.id, "bank");
    expect(bank.csv).toContain("BOC 0001234567");
    await markPayrollPaid(t.finance.actor, run.run!.id, "2026-12-24");
    expect((await prisma.payrollRun.findUniqueOrThrow({ where: { id: run.run!.id } })).status).toBe("locked");
    expect(await myPayslips(staff.actor)).toHaveLength(1);
    await expect(prepareRun(t.hr.actor, "2026-12")).rejects.toThrow(/locked/);
  });
});

describe("HR-S6 / HR-S7 / MGT-S5 / CRM-S12 / REN-S9 offboarding", () => {
  it("starts on the exit date, blocks exit while work and equipment are still owned, and revokes access at 17:30", async () => {
    const t = await team();
    const leaver = await userWithActor(["sales"]);
    const e = await hire(t.hr.actor, { userId: leaver.user.id, joinDate: "2025-01-06" });
    const company = await prisma.company.create({ data: { name: "Galle Spice", normalizedName: "galle spice" } });
    for (let i = 0; i < 2; i++)
      await prisma.opportunity.create({
        data: {
          number: `OPP-2026-90${i}`,
          companyId: company.id,
          title: "Deal",
          ownerId: leaver.user.id,
          nextAction: "Call",
          nextActionDueAt: new Date(),
        },
      });
    // CRM-S12 an open lead, MGT-S5 an open task (plus their own onboarding step), REN-S9 a domain whose login and 2FA device the leaver holds.
    const lead = await prisma.lead.create({
      data: {
        number: "LEAD-2026-0900",
        companyName: "Galle Spice",
        contactName: "Sita",
        ownerId: leaver.user.id,
        firstContactDueAt: new Date(),
      },
    });
    await prisma.task.create({
      data: { title: "Send the revised quote", ownerId: leaver.user.id, dueAt: at("2026-12-15T17:00:00") },
    });
    const domain = await prisma.renewalItem.create({
      data: {
        kind: "domain",
        name: "gallespice.lk",
        provider: "LK Domain Registry",
        cost: "6500",
        billingCycle: "annual",
        renewalDate: new Date("2027-03-01T00:00:00Z"),
        ownerId: t.admin.user.id,
        credentialHolderUserId: leaver.user.id,
        twoFactorHolderUserId: leaver.user.id,
        nextAction: "Review",
        nextActionDueAt: new Date(),
      },
    });
    const laptop = await registerAsset(t.admin.actor, {
      type: "laptop",
      model: "ThinkPad E14",
      serial: "PF3X",
      condition: "good",
    });
    await assignAsset(t.admin.actor, laptop.id, { employeeId: e.id, condition: "good" });
    const fresh = await prisma.employee.findUniqueOrThrow({ where: { id: e.id } });
    await setExitDate(t.hr.actor, e.id, { exitDate: "2026-12-11", reason: "Resigned", version: fresh.version });
    await settle();
    const view = await offboardingView(t.hr.actor, e.id);
    expect(view?.items).toHaveLength(6);
    expect(view?.blockerText.join(" ")).toMatch(
      /1 open lead.*2 open deal.*2 open task.*1 renewal\(s\) owned or with their login \/ 2FA.*1 asset/,
    );
    expect(
      await prisma.task.count({ where: { relatedEntityType: "OffboardingCase", relatedEntityId: view!.case.id } }),
    ).toBe(6);
    await expect(completeItem(t.finance.actor, e.id, "finalSettlementAt")).rejects.toThrow(/equipment/);
    await expect(completeOffboarding(t.hr.actor, e.id)).rejects.toThrow(/still owned/);
    // Access: not before 17:30 on the exit day, then immediately.
    expect((await runExitAccessRevocation(at("2026-12-11T16:00:00"))).revoked).toBe(0);
    expect((await runExitAccessRevocation(at("2026-12-11T17:31:00"))).revoked).toBe(1);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: leaver.user.id } })).status).toBe("deactivated");
    expect(await prisma.session.count({ where: { userId: leaver.user.id, revokedAt: null } })).toBe(0);
    const moved = await reassignOwnership(t.hr.actor, e.id, t.sales.user.id);
    expect(moved).toMatchObject({ leads: 1, opportunities: 2, tasks: 2, renewalLogins: 1 });
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } })).ownerId).toBe(t.sales.user.id);
    expect(await prisma.renewalItem.findUniqueOrThrow({ where: { id: domain.id } })).toMatchObject({
      ownerId: t.admin.user.id,
      credentialHolderUserId: t.sales.user.id,
      twoFactorHolderUserId: t.sales.user.id,
    });
    // The record names the new holder; moving the actual login and 2FA device is a task for them.
    expect(
      await prisma.task.count({
        where: { ownerId: t.sales.user.id, relatedEntityId: domain.id, sourceKey: { contains: "renewal-login" } },
      }),
    ).toBe(1);
    await returnAsset(t.admin.actor, laptop.id, { condition: "fair", notes: "Scratched lid" });
    for (const f of ["googleSuspendedAt", "assetsReturnedAt", "exitDocumentsAt"] as const)
      await completeItem(t.hr.actor, e.id, f);
    await completeItem(t.finance.actor, e.id, "finalSettlementAt");
    await completeOffboarding(t.hr.actor, e.id);
    expect((await prisma.employee.findUniqueOrThrow({ where: { id: e.id } })).status).toBe("exited");
  });
});

describe("HR-03 recruitment", () => {
  it("an offer needs the Owner's approval before the candidate is hired", async () => {
    const t = await team();
    const role = await openRole(t.hr.actor, { title: "Junior developer", department: "Delivery" });
    const c = await addCandidate(t.hr.actor, role.id, { name: "Dilshan", email: "dilshan@example.com" });
    await expect(moveCandidate(t.hr.actor, c.id, "hired")).rejects.toThrow(/Owner/);
    await moveCandidate(t.hr.actor, c.id, "offer", {
      offerSummary: "Junior developer from 1 Jan, LKR 120k a month",
      monthlyOffer: "120000",
    });
    const cand = await prisma.candidate.findUniqueOrThrow({ where: { id: c.id } });
    const a = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: cand.offerApprovalId! } });
    expect(a.type).toBe("contract");
    await decideApproval(await actorFor(t.owner.user.id), a.id, { decision: "approve", version: a.version });
    await settle();
    await moveCandidate(t.hr.actor, c.id, "hired");
    expect((await prisma.recruitment.findUniqueOrThrow({ where: { id: role.id } })).status).toBe("closed");
  });
});

describe("AST-01 / AST-02 / HR-S9 assets", () => {
  it("a warranty becomes a renewal reminded at 30 days; a lost laptop is written off only with approval", async () => {
    const t = await team();
    const a = await registerAsset(t.admin.actor, {
      type: "laptop",
      model: "MacBook Air",
      warrantyExpiry: "2027-01-05",
    });
    expect(a.tag).toBe("AST-2026-0001");
    const r = await prisma.renewalItem.findUniqueOrThrow({ where: { id: a.renewalId! } });
    expect(r).toMatchObject({ kind: "warranty", reminderOffsets: [60, 30, 7] });
    await runRenewalReminders(at("2026-12-06T07:00:00"));
    expect(await prisma.task.count({ where: { relatedEntityId: r.id, ownerId: t.admin.user.id } })).toBeGreaterThan(0);
    const e = await hire(t.hr.actor);
    await assignAsset(t.admin.actor, a.id, { employeeId: e.id, condition: "new" });
    await expect(reportLoss(t.admin.actor, a.id, { kind: "lost", details: "Lost" })).rejects.toBeInstanceOf(
      ValidationError,
    );
    const approval = await reportLoss(t.admin.actor, a.id, {
      kind: "lost",
      details: "Left in a taxi on the way to a client",
    });
    expect(approval.ownerId).toBe(t.owner.user.id);
    expect((await prisma.asset.findUniqueOrThrow({ where: { id: a.id } })).status).toBe("assigned");
    // AST-02 / 5.6: the write-off is a money decision — the Owner decides it (E-87: no second 2FA code).
    await decideApproval(await actorFor(t.owner.user.id), approval.id, {
      decision: "approve",
      version: approval.version,
    });
    await settle();
    const after = await prisma.asset.findUniqueOrThrow({ where: { id: a.id } });
    expect(after.status).toBe("lost");
    expect(after.assignedToEmployeeId).toBeNull();
    await expect(registerAsset(t.sales.actor, { type: "phone", model: "Pixel" })).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });
});
