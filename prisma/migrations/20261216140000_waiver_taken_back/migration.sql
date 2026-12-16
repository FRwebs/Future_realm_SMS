-- AlterEnum
-- A waiver the bursary asked for and then took back was being recorded as REJECTED, which reads
-- to the person who asked as though somebody refused them. Taking a request back is not a refusal.
ALTER TYPE "FeeWaiverStatus" ADD VALUE 'WITHDRAWN';
