-- M4 Finance: owner-approved invoice void and write-off (FIN-02, FIN-06);
-- per-bank CSV column mapping for statement import (FIN-12).
ALTER TYPE "ApprovalType" ADD VALUE IF NOT EXISTS 'invoice_void';
ALTER TYPE "ApprovalType" ADD VALUE IF NOT EXISTS 'write_off';

ALTER TABLE "BankAccount" ADD COLUMN "csvMapping" JSONB;
