-- A Back Office person's data scope (BRD M11.2): which schools their queries may reach. Empty = the default for their role.
ALTER TABLE "InternalProfile" ADD COLUMN "dataScope" TEXT;
