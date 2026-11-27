import { PrismaClient, type Prisma } from "@prisma/client";

/**
 * One PrismaClient per process. In dev, Next.js hot-reload would otherwise
 * open a new pool on every change.
 */
const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

export const prisma: PrismaClient =
  globalForPrisma.prisma ??
  new PrismaClient({ log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"] });

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = prisma;

/** A Prisma transaction client — services take this so the caller owns the transaction. */
export type Tx = Prisma.TransactionClient;

/** Either the root client or a transaction client. */
export type Db = PrismaClient | Tx;
