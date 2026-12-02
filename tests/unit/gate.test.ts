import { describe, expect, it } from "vitest";
import { emptyAccess, type UserActor } from "@/server/policies/actor";
import { isStepUpFresh, requireStepUp, requireTwoFactor, STEP_UP_WINDOW_MS } from "@/server/policies/access";
import { StepUpRequiredError, TwoFactorRequiredError } from "@/server/errors";
import { safeNext, sessionGate, type GatePurpose } from "@/server/auth/gate";
import type { SessionResult } from "@/server/services/auth";

const actor = (over: Partial<UserActor> = {}): UserActor => ({
  kind: "user",
  userId: "u1",
  email: "a@bizmastersolutions.lk",
  name: "A",
  roleKeys: ["sales"],
  access: emptyAccess(),
  isOwner: false,
  isAdmin: false,
  sessionId: "s1",
  twoFactorVerifiedAt: null,
  stepUpAt: null,
  ip: null,
  userAgent: null,
  ...over,
});

const ok = (over: { enrolled?: boolean; verified?: boolean; mustChange?: boolean } = {}): SessionResult => ({
  ok: true,
  actor: actor({ twoFactorVerifiedAt: over.verified ? new Date() : null }),
  twoFactorEnrolled: over.enrolled ?? true,
  mustChangePassword: over.mustChange ?? false,
});

const PURPOSES: GatePurpose[] = ["app", "two_factor_setup", "two_factor_verify", "change_password"];

describe("SEC-S1 user without 2FA → forced set-up, no other route accessible", () => {
  it.each(PURPOSES)("not enrolled: %s → only the set-up page is allowed", (purpose) => {
    const gate = sessionGate(ok({ enrolled: false }), purpose);
    if (purpose === "two_factor_setup") expect(gate.kind).toBe("allow");
    else expect(gate).toEqual({ kind: "redirect", to: "/two-factor/setup" });
  });

  it.each(PURPOSES)("enrolled but not verified this session: %s → verify first", (purpose) => {
    const gate = sessionGate(ok({ enrolled: true, verified: false }), purpose);
    if (purpose === "two_factor_verify") expect(gate.kind).toBe("allow");
    else expect(gate).toEqual({ kind: "redirect", to: "/two-factor/verify" });
  });

  it("temporary password must be changed before anything else", () => {
    expect(sessionGate(ok({ verified: true, mustChange: true }), "app")).toEqual({
      kind: "redirect",
      to: "/change-password",
    });
    expect(sessionGate(ok({ verified: true, mustChange: true }), "change_password").kind).toBe("allow");
  });

  it("fully verified: the app opens and the 2FA pages send you home", () => {
    expect(sessionGate(ok({ verified: true }), "app").kind).toBe("allow");
    expect(sessionGate(ok({ verified: true }), "two_factor_setup")).toEqual({ kind: "redirect", to: "/" });
  });

  it("no session → login", () => {
    for (const p of PURPOSES)
      expect(sessionGate({ ok: false, problem: "idle" }, p)).toEqual({ kind: "redirect", to: "/login" });
  });

  it("service-level guard refuses an unverified actor", () => {
    expect(() => requireTwoFactor(actor())).toThrow(TwoFactorRequiredError);
  });
});

describe("5.6 / 11.4 step-up freshness (15 minutes)", () => {
  const now = new Date("2026-11-27T10:00:00Z");

  it("accepts a verification within the window", () => {
    const a = actor({ twoFactorVerifiedAt: new Date(now.getTime() - STEP_UP_WINDOW_MS + 1000) });
    expect(isStepUpFresh(a, now)).toBe(true);
    expect(() => requireStepUp(a, now)).not.toThrow();
  });

  it("E-87 asks for no new code after 15 minutes; the sign-in 2FA is enough", () => {
    const a = actor({ twoFactorVerifiedAt: new Date(now.getTime() - STEP_UP_WINDOW_MS - 1000) });
    expect(isStepUpFresh(a, now)).toBe(false);
    expect(() => requireStepUp(a, now)).not.toThrow(StepUpRequiredError);
    // A session that never passed 2FA is still refused.
    expect(() => requireStepUp(actor({ twoFactorVerifiedAt: null }), now)).toThrow(TwoFactorRequiredError);
  });

  it("a recent step-up refreshes an old login verification", () => {
    const a = actor({
      twoFactorVerifiedAt: new Date(now.getTime() - 3 * 3600_000),
      stepUpAt: new Date(now.getTime() - 60_000),
    });
    expect(isStepUpFresh(a, now)).toBe(true);
  });
});

describe("open-redirect guard", () => {
  it("only allows same-origin relative paths", () => {
    expect(safeNext("/approvals")).toBe("/approvals");
    expect(safeNext("//evil.example")).toBe("/");
    expect(safeNext("/\\evil.example")).toBe("/");
    expect(safeNext("https://evil.example")).toBe("/");
    expect(safeNext(null, "/command")).toBe("/command");
  });
});
