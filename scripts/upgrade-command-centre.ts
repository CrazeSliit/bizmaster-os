/**
 * Data step for the Command Centre (v1.1). Run it once, after `prisma db push` has added the columns:
 *
 *   pnpm upgrade:command-centre            # shows what would change, changes nothing
 *   pnpm upgrade:command-centre --apply    # changes it
 *
 * It groups the lead sources, adds "Observation", and gives existing invoices their kind (advance, interim,
 * final or recurring). It is safe to run again: the second run finds nothing to change.
 */
import { parseArgs } from "node:util";
import { prisma } from "../src/server/db";
import { writeAudit } from "../src/server/audit/logger";
import { systemActor } from "../src/server/policies/actor";
import { applyInvoiceKinds, planInvoiceKinds } from "../src/server/services/command-centre/backfill";
import { LEAD_SOURCES } from "../prisma/seed-modules";

async function leadSources(apply: boolean): Promise<string[]> {
  const existing = new Map((await prisma.leadSource.findMany()).map((s) => [s.key, s]));
  // Sources that were removed stay removed; only Observation is new.
  const todo = LEAD_SOURCES.map((s, i) => ({ ...s, sortOrder: i, now: existing.get(s.key) })).filter((s) =>
    s.now ? s.now.group !== s.group : s.key === "observation",
  );
  if (apply && todo.length) {
    await prisma.$transaction(async (tx) => {
      for (const { now, ...s } of todo) {
        if (now) await tx.leadSource.update({ where: { key: s.key }, data: { group: s.group } });
        else await tx.leadSource.create({ data: s });
      }
      await writeAudit(tx, {
        actor: systemActor("command-centre.backfill"),
        action: "lead_source.group_backfill",
        entityType: "LeadSource",
        entityId: "all",
        meta: { sources: todo.map((s) => `${s.key} → ${s.group}`) },
      });
    });
  }
  return todo.map((s) => `${s.now ? "group" : "add"} ${s.label} → ${s.group}`);
}

async function main() {
  const { values } = parseArgs({ options: { apply: { type: "boolean", default: false } } });
  const [ready] = await prisma.$queryRaw<
    { n: bigint }[]
  >`SELECT count(*) AS n FROM information_schema.columns WHERE table_schema = current_schema() AND ((table_name = 'Invoice' AND column_name = 'kind') OR (table_name = 'LeadSource' AND column_name = 'group'))`;
  if (Number(ready.n) !== 2) throw new Error("The new columns are missing. Run `pnpm exec prisma db push` first.");

  const sources = await leadSources(values.apply);
  const plan = values.apply ? await applyInvoiceKinds() : await planInvoiceKinds();
  const verb = values.apply ? "Changed" : "Would change";
  console.log(
    `${verb} ${sources.length} lead source${sources.length === 1 ? "" : "s"}${sources.length ? `: ${sources.join("; ")}` : ""}.`,
  );
  console.log(`${verb} ${plan.changes.length} invoice${plan.changes.length === 1 ? "" : "s"}.`);
  for (const c of plan.changes) console.log(`  ${c.number ?? `draft ${c.id}`}: ${c.from} → ${c.to}`);
  if (plan.unmatched.length) {
    console.log(`Deal invoices that match no instalment and stay as they are (${plan.unmatched.length}). Check them:`);
    for (const u of plan.unmatched) console.log(`  ${u.number ?? `draft ${u.id}`}: "${u.label ?? "no label"}"`);
  }
  if (!values.apply && (sources.length || plan.changes.length))
    console.log("Nothing was changed. Run again with --apply to change it.");
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
