-- A security flag can be given to a named person to look at, before it is reviewed and closed.
ALTER TABLE "InternalAnomaly" ADD COLUMN "assignedToId" TEXT;
ALTER TABLE "InternalAnomaly" ADD COLUMN "assignedAt" TIMESTAMP(3);
