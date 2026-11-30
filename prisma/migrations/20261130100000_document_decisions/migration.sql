-- A family's uploaded document waits for the registrar: it is accepted (verifiedAt) or declined with a reason, and only an accepted one counts as on file.
ALTER TABLE "StudentDocument" ADD COLUMN "declinedAt" TIMESTAMP(3);
ALTER TABLE "StudentDocument" ADD COLUMN "declinedReason" TEXT;
