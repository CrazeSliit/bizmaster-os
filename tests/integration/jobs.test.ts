/** Worker job schedule (3.1): every job is registered, Colombo cron, and runs as a plain function. */
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { JOBS, cleanupAuthRecords } from "@/jobs/schedule";
import { createUser, resetDb } from "./helpers";

beforeEach(resetDb);

describe("worker schedule", () => {
  it("registers the M1 jobs with valid cron expressions", () => {
    expect(JOBS.map((j) => j.name).sort()).toEqual([
      "approvals-escalate",
      "maintenance-auth-cleanup",
      "notifications-digest",
      "notifications-email",
    ]);
    for (const j of JOBS) expect(j.cron.split(" ")).toHaveLength(5);
  });

  it("every job runs cleanly on an empty database", async () => {
    for (const j of JOBS) await expect(j.run(new Date("2026-11-27T02:00:00Z"))).resolves.toBeDefined();
  });

  it("cleans up long-expired sessions and old login attempts only", async () => {
    const u = await createUser(["sales"]);
    const now = new Date("2026-11-27T00:00:00Z");
    await prisma.session.createMany({
      data: [
        { userId: u.id, expiresAt: new Date(now.getTime() - 40 * 86400_000) },
        { userId: u.id, expiresAt: new Date(now.getTime() + 3600_000) },
      ],
    });
    await prisma.loginAttempt.createMany({
      data: [
        { email: u.email, kind: "password", success: false, createdAt: new Date(now.getTime() - 100 * 86400_000) },
        { email: u.email, kind: "password", success: true, createdAt: now },
      ],
    });
    expect(await cleanupAuthRecords(now)).toEqual({ sessions: 1, attempts: 1 });
    expect(await prisma.session.count()).toBe(1);
    expect(await prisma.loginAttempt.count()).toBe(1);
  });
});
