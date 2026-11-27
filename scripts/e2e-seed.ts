/** Seeds the throwaway E2E database (called by scripts/e2e-server.ts). Test-only data. */
import { PrismaClient } from "@prisma/client";
import { encryptField } from "../src/server/security/crypto";
import { hashSecret } from "../src/server/security/password";
import { seedReference } from "../prisma/seed";
import { E2E_PASSWORD, E2E_USERS } from "../tests/e2e/fixtures";

async function main() {
  const db = new PrismaClient();
  try {
    await seedReference(db);
    const passwordHash = await hashSecret(E2E_PASSWORD);
    const ids: Record<string, string> = {};
    for (const u of E2E_USERS) {
      const roles = await db.role.findMany({ where: { key: { in: u.roleKeys } } });
      const row = await db.user.create({
        data: {
          email: u.email,
          name: u.name,
          passwordHash,
          roles: { create: roles.map((r) => ({ roleId: r.id })) },
          ...(u.totpSecret
            ? { twoFactor: { create: { secretEncrypted: encryptField(u.totpSecret), confirmedAt: new Date() } } }
            : {}),
        },
      });
      ids[u.key] = row.id;
    }
    // One pending approval: Admin/Ops asks Finance to approve a small one-off expense (5.6).
    await db.approvalRequest.create({
      data: {
        type: "expense_one_off",
        subjectType: "Expense",
        subjectId: "e2e-expense-1",
        title: "E2E office chairs",
        reason: "Two chairs broke.",
        amount: "12000.00",
        currency: "LKR",
        fxRate: "1",
        requestedById: ids.admin_ops,
        ownerId: ids.finance,
        approverRoleKey: "finance",
        ruleId: "seed-rule-one-off-small",
        nextAction: "Approve or reject: E2E office chairs",
        nextActionDueAt: new Date(Date.now() + 2 * 86400_000),
      },
    });
    console.log(`E2E database seeded with ${E2E_USERS.length} users.`);
  } finally {
    await db.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
