/**
 * Section 11.5 security scenarios SEC-S1 … SEC-S5 (M1 acceptance).
 */
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { ForbiddenError, ValidationError } from "@/server/errors";
import { requireArea } from "@/server/policies/access";
import { canOpenRoute, routeForPath } from "@/server/policies/routes";
import { sessionGate } from "@/server/auth/gate";
import { createSession, validateSession } from "@/server/services/auth";
import { changeUserRoles, countActiveAdmins, deactivateUser } from "@/server/services/users";
import { exportAuditCsv, requireSensitiveExport } from "@/server/services/audit-query";
import { actorFor, auditEntries, createUser, enrolTotp, resetDb, userWithActor } from "./helpers";

const meta = { ip: "203.0.113.5", userAgent: "vitest" };

beforeEach(resetDb);

// HR-S2: a new hire signing in on day 1 is exactly this user — no 2FA yet.
describe("SEC-S1 / HR-S2 user without 2FA logs in → forced setup, no other route accessible", () => {
  it("a fresh session of a user without 2FA is gated to /two-factor/setup for every app route", async () => {
    const user = await createUser(["owner"]);
    const sessionId = await createSession(user.id, "password", meta);
    const result = await validateSession(sessionId, meta);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.twoFactorEnrolled).toBe(false);
    for (const path of ["/", "/admin", "/approvals", "/settings", "/crm/leads", "/account"]) {
      expect(sessionGate(result, "app"), path).toEqual({ kind: "redirect", to: "/two-factor/setup" });
    }
    expect(sessionGate(result, "two_factor_setup").kind).toBe("allow");
  });

  it("an enrolled user must verify the code each session before reaching the app", async () => {
    const user = await createUser(["sales"]);
    await enrolTotp(user.id);
    const result = await validateSession(await createSession(user.id, "google", meta), meta);
    expect(result.ok && sessionGate(result, "app")).toEqual({ kind: "redirect", to: "/two-factor/verify" });
  });
});

describe("SEC-S2 Owner tries to deactivate the second-to-last admin → blocked", () => {
  it("blocks deactivating or demoting an admin when only two remain", async () => {
    const { actor: owner } = await userWithActor(["owner"]);
    const admin = await createUser(["admin_ops"]);
    expect(await countActiveAdmins()).toBe(2);

    await expect(deactivateUser(owner, admin.id, admin.version)).rejects.toThrow(ValidationError);
    await expect(changeUserRoles(owner, admin.id, ["sales"], admin.version)).rejects.toThrow(
      /at least 2 active admins/,
    );
    expect((await prisma.user.findUniqueOrThrow({ where: { id: admin.id } })).status).toBe("active");
  });

  it("allows it once a third admin exists", async () => {
    const { actor: owner } = await userWithActor(["owner"]);
    const admin = await createUser(["admin_ops"]);
    await createUser(["admin_ops"]);
    await deactivateUser(owner, admin.id, admin.version);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: admin.id } })).status).toBe("deactivated");
    expect(await countActiveAdmins()).toBe(2);
  });

  it("an Owner cannot change their own roles, and a demoted Owner loses the power to change others", async () => {
    const { actor: owner1 } = await userWithActor(["owner"]);
    const owner2 = await createUser(["owner"]);
    await createUser(["admin_ops"]);
    await expect(changeUserRoles(owner1, owner1.userId, ["admin_ops"], 1)).rejects.toThrow(/another Owner/);
    await changeUserRoles(owner1, owner2.id, ["admin_ops"], owner2.version);
    const owner2Actor = await actorFor(owner2.id);
    await expect(changeUserRoles(owner2Actor, owner1.userId, ["admin_ops"], 1)).rejects.toThrow(ForbiddenError);
  });

  it("refuses to let you deactivate yourself", async () => {
    const { actor: owner } = await userWithActor(["owner"]);
    await expect(deactivateUser(owner, owner.userId, 1)).rejects.toThrow(/your own account/);
  });
});

describe("SEC-S3 role changed from Finance to Sales → next request uses new permissions; audit entry", () => {
  it("applies immediately — no cache — and is audited", async () => {
    const { actor: owner } = await userWithActor(["owner"]);
    await createUser(["admin_ops"]);
    const finance = await createUser(["finance"]);
    const sessionId = await createSession(finance.id, "password", meta);
    await prisma.session.update({ where: { id: sessionId }, data: { twoFactorVerifiedAt: new Date() } });

    const before = await validateSession(sessionId, meta);
    if (!before.ok) throw new Error("session invalid");
    expect(canOpenRoute(before.actor, routeForPath("/finance/invoices")!)).toBe(true);
    expect(canOpenRoute(before.actor, routeForPath("/crm/opportunities")!)).toBe(true); // Finance → CRM limited

    await changeUserRoles(owner, finance.id, ["sales"], finance.version);

    const after = await validateSession(sessionId, meta);
    if (!after.ok) throw new Error("session invalid");
    expect(after.actor.roleKeys).toEqual(["sales"]);
    expect(canOpenRoute(after.actor, routeForPath("/finance/invoices")!)).toBe(false);
    expect(after.actor.access.crm).toBe("full");

    const [entry] = await auditEntries({ action: "user.roles_change", entityId: finance.id });
    expect(entry.diff).toMatchObject({ before: { roleKeys: ["finance"] }, after: { roleKeys: ["sales"] } });
    expect(entry.actorId).toBe(owner.userId);
  });

  it("role changes are Owner-only (E-87: the sign-in 2FA is enough)", async () => {
    const { actor: admin } = await userWithActor(["admin_ops"]);
    const target = await createUser(["sales"]);
    await expect(changeUserRoles(admin, target.id, ["finance"], target.version)).rejects.toThrow(ForbiddenError);

    const { actor: owner } = await userWithActor(["owner"], { verifiedAgoMs: 20 * 60_000 });
    await changeUserRoles(owner, target.id, ["finance"], target.version);
    expect(await auditEntries({ action: "user.roles_change", entityId: target.id, outcome: "success" })).toHaveLength(
      1,
    );
  });
});

describe("SEC-S4 Sales calls an HR endpoint → 403 and audit 'denied' entry", () => {
  it("the HR area guard used by /api/hr/* refuses Sales and records the denial", async () => {
    const { actor: sales } = await userWithActor(["sales"]);
    await expect(
      requireArea(sales, "hr", "limited", { action: "hr.employee.view", entityType: "Employee", entityId: "emp_1" }),
    ).rejects.toMatchObject({ status: 403 });
    const [denied] = await auditEntries({ outcome: "denied", entityId: "emp_1" });
    expect(denied).toMatchObject({ actorId: sales.userId, action: "hr.employee.view", entityType: "Employee" });
  });

  it("HR and the Owner pass the same guard", async () => {
    for (const role of ["hr", "owner"] as const) {
      const { actor } = await userWithActor([role]);
      await expect(
        requireArea(actor, "hr", "limited", { action: "hr.employee.view", entityType: "Employee" }),
      ).resolves.toBe(actor);
    }
  });
});

describe("SEC-S5 export of sensitive data → requires step-up 2FA; audited", () => {
  it("E-87 an export needs only the sign-in 2FA, and is still audited", async () => {
    const { actor } = await userWithActor(["owner"], { verifiedAgoMs: 16 * 60_000 });
    await exportAuditCsv(actor, {});
    expect(await auditEntries({ action: "export" })).toHaveLength(1);
  });

  it("allows it after step-up and records who exported what", async () => {
    const { actor } = await userWithActor(["owner"]);
    const csv = await exportAuditCsv(actor, {});
    expect(csv.split("\r\n")[0]).toBe("seq,at,actorId,action,entityType,entityId,outcome,sensitivity,ip,diff");
    const [entry] = await auditEntries({ action: "export" });
    expect(entry).toMatchObject({ actorId: actor.userId, entityType: "AuditLog" });
    expect(entry.diff).toMatchObject({ meta: { description: "audit log CSV" } });
  });

  it("the shared guard marks payroll exports as HR-sensitive (Owner-only audit visibility)", async () => {
    const { actor } = await userWithActor(["owner"]);
    await requireSensitiveExport(actor, {
      entityType: "PayrollRun",
      description: "payroll CSV",
      rowCount: 9,
      sensitivity: "hr",
    });
    const [entry] = await auditEntries({ action: "export" });
    expect(entry.sensitivity).toBe("hr");
  });

  it("Sales cannot export the audit log at all", async () => {
    const { actor } = await userWithActor(["sales"]);
    await expect(exportAuditCsv(actor, {})).rejects.toThrow(ForbiddenError);
  });
});
