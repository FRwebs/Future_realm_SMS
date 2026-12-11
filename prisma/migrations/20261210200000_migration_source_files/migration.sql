-- A migration's original files, sealed, until their delete-by date.
CREATE TABLE "MigrationSourceFile" (
    "id" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "sealed" BYTEA,
    "uploadedById" TEXT,
    "uploadedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deletedAt" TIMESTAMP(3),
    CONSTRAINT "MigrationSourceFile_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "MigrationSourceFile_jobId_idx" ON "MigrationSourceFile"("jobId");
ALTER TABLE "MigrationSourceFile" ADD CONSTRAINT "MigrationSourceFile_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "MigrationJob"("id") ON DELETE CASCADE ON UPDATE CASCADE;
