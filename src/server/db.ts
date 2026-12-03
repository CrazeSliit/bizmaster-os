import { PrismaClient, type Prisma } from "@prisma/client";

/**
 * One PrismaClient per process. In dev, Next.js hot-reload would otherwise
 * open a new pool on every change.
 */
const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

export const prisma: PrismaClient =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
    // Each statement inside an interactive transaction is a round trip. Prisma's 5 s default is too
    // tight for a database far from the app (~0.3 s per statement measured to Neon us-east-1), so a
    // save with 15+ statements failed; 20 s still ends a stuck transaction (E-55).
    transactionOptions: { maxWait: 10_000, timeout: 20_000 },
  });

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = prisma;

/** A Prisma transaction client — services take this so the caller owns the transaction. */
export type Tx = Prisma.TransactionClient;

/** Either the root client or a transaction client. */
export type Db = PrismaClient | Tx;

/**
 * Run independent reads together on the shared client — on a distant database every sequential
 * query costs a full round trip — and one after another inside a transaction, which has a single
 * connection anyway (Prisma advises against parallel queries in an interactive transaction).
 */
export async function together<T extends unknown[]>(
  db: Db,
  ...reads: { [K in keyof T]: () => Promise<T[K]> }
): Promise<T> {
  if (db === prisma) return (await Promise.all(reads.map((r) => r()))) as T;
  const out: unknown[] = [];
  for (const r of reads) out.push(await r());
  return out as T;
}
