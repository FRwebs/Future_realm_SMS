-- A subject mapping between template versions is a record of how history reads, so it is retired, not deleted:
-- the row stays, with when, by whom and why it stopped applying.
ALTER TABLE "TemplateSubjectMapping" ADD COLUMN "retiredAt" TIMESTAMP(3);
ALTER TABLE "TemplateSubjectMapping" ADD COLUMN "retiredById" TEXT;
ALTER TABLE "TemplateSubjectMapping" ADD COLUMN "retiredReason" TEXT;
