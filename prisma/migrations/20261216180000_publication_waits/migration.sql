-- AlterTable
-- A publication asked for and waiting on a decision has to remember exactly which arms, level and
-- children it covers, so the approver grants the thing that was asked for and not a wider sweep.
ALTER TABLE "CardBatch" ADD COLUMN "scopeJson" JSONB;
