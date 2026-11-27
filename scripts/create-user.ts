/**
 * Bootstrap a user from the server shell — how the first Owner gets in
 * (sign-in is invite-only; everyone after that is invited from /admin/users).
 *
 *   pnpm user:create --email owner@bizmastersolutions.lk --name "Full Name" --role owner
 *   BOOTSTRAP_PASSWORD='a temporary passphrase' pnpm user:create …   # optional password fallback
 *
 * Without BOOTSTRAP_PASSWORD the user signs in with Google Workspace only.
 * A temporary password must be changed at first sign-in; 2FA set-up is
 * mandatory either way (11.4). The action is written to the audit log.
 */
import { PrismaClient } from "@prisma/client";
import { parseArgs } from "node:util";
import { isRoleKey } from "../src/server/policies/matrix";
import { hashSecret, passwordProblem } from "../src/server/security/password";
import { sanitize } from "../src/server/audit/logger";

async function main() {
  const { values } = parseArgs({
    options: {
      email: { type: "string" },
      name: { type: "string" },
      role: { type: "string", multiple: true },
    },
  });
  const email = values.email?.trim().toLowerCase();
  const name = values.name?.trim();
  const roles = values.role ?? [];
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error("--email is required");
  if (!name || name.length < 2) throw new Error("--name is required");
  if (!roles.length || !roles.every(isRoleKey)) {
    throw new Error("--role is required: owner | admin_ops | sales | finance | hr | project_team (repeatable)");
  }

  const password = process.env.BOOTSTRAP_PASSWORD;
  if (password) {
    const problem = passwordProblem(password, email);
    if (problem) throw new Error(`BOOTSTRAP_PASSWORD: ${problem}`);
  }

  const db = new PrismaClient();
  try {
    const roleRows = await db.role.findMany({ where: { key: { in: roles } } });
    if (roleRows.length !== roles.length) throw new Error("Roles are missing — run `pnpm db:seed` first.");
    if (await db.user.findUnique({ where: { email } }))
      throw new Error(`${email} already exists — one email, one user.`);

    const user = await db.$transaction(async (tx) => {
      const created = await tx.user.create({
        data: {
          email,
          name,
          passwordHash: password ? await hashSecret(password) : null,
          mustChangePassword: !!password,
          roles: { create: roleRows.map((r) => ({ roleId: r.id })) },
        },
      });
      await tx.auditLog.create({
        data: {
          action: "user.bootstrap",
          entityType: "User",
          entityId: created.id,
          diff:
            sanitize({
              after: { email, name, roleKeys: roles, temporaryPassword: !!password },
              system: "scripts/create-user",
            }) ?? {},
        },
      });
      return created;
    });
    console.log(
      `Created ${user.email} (${roles.join(", ")}). ${password ? "Sign in with the temporary password, then change it." : "Sign in with Google Workspace."} 2FA set-up is required at first sign-in.`,
    );
  } finally {
    await db.$disconnect();
  }
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
