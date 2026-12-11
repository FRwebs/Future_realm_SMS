-- A message going out, or a family's reply coming in, is its own kind of audit entry, so the log can be filtered to it.
ALTER TYPE "AuditAction" ADD VALUE IF NOT EXISTS 'SEND';
