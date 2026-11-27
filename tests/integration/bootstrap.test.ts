/** `pnpm user:create` — the first Owner's way in (sign-in is invite-only). Runs the real script. */
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { verifySecret } from "@/server/security/password";
import { resetDb } from "./helpers";

beforeEach(resetDb);

function run(args: string[], extraEnv: Record<string, string> = {}): { ok: boolean; out: string } {
  try {
    const out = execFileSync(
      process.execPath,
      [join("node_modules", "tsx", "dist", "cli.mjs"), join("scripts", "create-user.ts"), ...args],
      {
        env: { ...process.env, BOOTSTRAP_PASSWORD: "", ...extraEnv },
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    return { ok: true, out };
  } catch (e) {
    const err = e as { stderr?: string; stdout?: string };
    return { ok: false, out: `${err.stdout ?? ""}${err.stderr ?? ""}` };
  }
}

describe("bootstrap the first Owner", () => {
  it("creates a Google-only Owner and audits it", async () => {
    const res = run(["--email", "First.Owner@bizmastersolutions.lk", "--name", "First Owner", "--role", "owner"]);
    expect(res.ok, res.out).toBe(true);
    const user = await prisma.user.findUniqueOrThrow({
      where: { email: "first.owner@bizmastersolutions.lk" },
      include: { roles: { include: { role: true } } },
    });
    expect(user).toMatchObject({ passwordHash: null, mustChangePassword: false });
    expect(user.roles.map((r) => r.role.key)).toEqual(["owner"]);
    expect(await prisma.auditLog.count({ where: { action: "user.bootstrap", entityId: user.id } })).toBe(1);
  }, 60_000);

  it("sets a temporary password that must be changed", async () => {
    const res = run(["--email", "a@bizmastersolutions.lk", "--name", "Admin A", "--role", "admin_ops"], {
      BOOTSTRAP_PASSWORD: "a temporary passphrase",
    });
    expect(res.ok, res.out).toBe(true);
    const user = await prisma.user.findUniqueOrThrow({ where: { email: "a@bizmastersolutions.lk" } });
    expect(user.mustChangePassword).toBe(true);
    expect(await verifySecret(user.passwordHash!, "a temporary passphrase")).toBe(true);
  }, 60_000);

  it("refuses duplicates, unknown roles and weak passwords", () => {
    expect(run(["--email", "x@bizmastersolutions.lk", "--name", "X Y", "--role", "owner"]).ok).toBe(true);
    expect(run(["--email", "x@bizmastersolutions.lk", "--name", "X Y", "--role", "owner"]).out).toMatch(
      /already exists/,
    );
    expect(run(["--email", "y@bizmastersolutions.lk", "--name", "Y Z", "--role", "superuser"]).out).toMatch(/--role/);
    expect(
      run(["--email", "z@bizmastersolutions.lk", "--name", "Z Z", "--role", "owner"], { BOOTSTRAP_PASSWORD: "short" })
        .out,
    ).toMatch(/12/);
  }, 120_000);
});
