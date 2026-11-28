/**
 * Number allocation (5.5). `allocateNumber` must run inside the transaction
 * that creates the record: the sequence row stays locked until commit, and a
 * rollback releases the number — so INV and CN are gap-free and unique under
 * concurrency.
 */
import { prisma, type Tx } from "@/server/db";
import { requireArea } from "@/server/policies/access";
import type { Actor } from "@/server/policies/actor";
import { getSetting } from "@/server/services/settings";
import { localYear } from "@/lib/dates";
import { SEQUENCES, SEQUENCE_KEYS, formatNumber, type SequenceKey } from "@/lib/numbering";

export async function allocateNumber(tx: Tx, key: SequenceKey, at: Date = new Date()): Promise<string> {
  const year = localYear(at);
  // Read through the caller's transaction, never the shared client: a transaction that waits for a
  // second pool connection can deadlock the pool under load (E-55).
  const prefixes = await getSetting(tx, "numbering.prefixes");
  const rows = await tx.$queryRaw<{ value: number }[]>`
    INSERT INTO "NumberSequence" ("id", "key", "year", "nextValue", "updatedAt")
    VALUES (gen_random_uuid()::text, ${key}, ${year}, 2, now())
    ON CONFLICT ("key", "year")
    DO UPDATE SET "nextValue" = "NumberSequence"."nextValue" + 1, "updatedAt" = now()
    RETURNING ("nextValue" - 1)::int AS value`;
  const value = rows[0]?.value;
  if (!value) throw new Error(`Could not allocate a ${key} number`);
  return formatNumber(prefixes[key] ?? key, year, value);
}

/** Settings page: current position of every sequence this year. */
export async function listSequences(actor: Actor, at: Date = new Date()) {
  await requireArea(actor, "admin", "limited", { action: "numbering.view", entityType: "NumberSequence" });
  const year = localYear(at);
  const [rows, prefixes] = await Promise.all([
    prisma.numberSequence.findMany({ where: { year } }),
    getSetting(prisma, "numbering.prefixes"),
  ]);
  return SEQUENCE_KEYS.map((key) => {
    const row = rows.find((r) => r.key === key);
    const next = row?.nextValue ?? 1;
    return {
      key,
      label: SEQUENCES[key].label,
      gapFree: SEQUENCES[key].gapFree,
      prefix: prefixes[key] ?? key,
      year,
      issued: next - 1,
      nextNumber: formatNumber(prefixes[key] ?? key, year, next),
    };
  });
}
