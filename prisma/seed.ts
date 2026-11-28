/**
 * Seed (BUILD_PROMPT Section 13, rule 17.10) — idempotent: running it again
 * never duplicates rows and never overwrites what an Owner has configured
 * (matrix cells, approval rules). Contains no secrets (rule 17.7).
 *
 *   pnpm db:seed                         # reference data
 *   SEED_DEMO=true pnpm db:seed          # + demo team (demo environment only)
 *   SEED_DEMO_PASSWORD=… lets demo users sign in with a password (else Google SSO only)
 */
import { PrismaClient } from "@prisma/client";
import { DEFAULT_MATRIX, ROLES, AREAS } from "../src/server/policies/matrix";
import { hashSecret } from "../src/server/security/password";
import { APPROVAL_RULES, BUSINESS_UNITS, DEMO_USERS, HOLIDAYS_2026 } from "./seed-data";
import { seedModules, seedSopTemplates } from "./seed-modules";

export async function seedReference(db: PrismaClient): Promise<void> {
  // Roles + access matrix (11.1). Missing cells are created; existing cells are left as configured.
  for (const def of ROLES) {
    const role = await db.role.upsert({
      where: { key: def.key },
      create: { key: def.key, name: def.name, description: def.description, isAdmin: def.isAdmin, isSystem: true },
      update: { name: def.name, description: def.description, isAdmin: def.isAdmin },
    });
    await db.permission.createMany({
      data: AREAS.map((area) => ({ roleId: role.id, area, level: DEFAULT_MATRIX[def.key][area] })),
      skipDuplicates: true,
    });
    // The Owner row is always Full (it cannot be edited down).
    if (def.key === "owner") {
      await db.permission.updateMany({ where: { roleId: role.id }, data: { level: "full" } });
    }
  }

  // Approval rules (5.6) — create once; Owner edits are kept.
  for (const r of APPROVAL_RULES) {
    await db.approvalRule.upsert({
      where: { id: r.id },
      create: { ...r, conditions: r.conditions, isSystem: true },
      update: {},
    });
  }

  // Business units (5.3).
  for (const [i, bu] of BUSINESS_UNITS.entries()) {
    await db.businessUnit.upsert({
      where: { key: bu.key },
      create: { ...bu, sortOrder: i },
      update: { name: bu.name, sortOrder: i },
    });
  }

  // Holidays — placeholder list, verified = false (Section 13).
  await db.holiday.createMany({
    data: HOLIDAYS_2026.map((h) => ({ ...h, date: new Date(`${h.date}T00:00:00Z`), verified: false })),
    skipDuplicates: true,
  });

  // Module reference data (Section 13): categories, sources, catalog, templates, risks, rollout, rules …
  await seedModules(db);
  await seedSopTemplates(db);
}

export async function seedDemoUsers(db: PrismaClient, password?: string): Promise<void> {
  const passwordHash = password ? await hashSecret(password) : null;
  for (const u of DEMO_USERS) {
    const user = await db.user.upsert({
      where: { email: u.email },
      create: { email: u.email, name: u.name, passwordHash },
      update: {},
    });
    const roles = await db.role.findMany({ where: { key: { in: u.roleKeys } } });
    for (const role of roles) {
      await db.roleAssignment.upsert({
        where: { userId_roleId: { userId: user.id, roleId: role.id } },
        create: { userId: user.id, roleId: role.id },
        update: {},
      });
    }
  }
}

async function main() {
  const db = new PrismaClient();
  try {
    await seedReference(db);
    console.log("Seeded roles, access matrix, approval rules, business units and 2026 holidays (verify).");
    if (process.env.SEED_DEMO === "true") {
      if (process.env.NODE_ENV === "production")
        throw new Error("Demo data is never seeded in production (Section 10).");
      await seedDemoUsers(db, process.env.SEED_DEMO_PASSWORD);
      console.log(
        `Seeded ${DEMO_USERS.length} demo users${process.env.SEED_DEMO_PASSWORD ? " with a password" : " (Google SSO only)"}.`,
      );
    }
  } finally {
    await db.$disconnect();
  }
}

// Run only when executed directly (tests import the functions).
if (process.argv[1]?.replace(/\\/g, "/").endsWith("prisma/seed.ts")) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
