-- A family could tell the school they had paid, or why a child was away, but could not show the bank slip or the hospital card.
-- The paper goes on its own row rather than on the submission, so the office's queue — which reads every submission — never drags
-- a megabyte of photograph behind it.
-- CreateTable
CREATE TABLE "SubmissionProof" (
    "id" TEXT NOT NULL,
    "submissionId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL DEFAULT 0,
    "dataUrl" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SubmissionProof_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SubmissionProof_submissionId_key" ON "SubmissionProof"("submissionId");

-- AddForeignKey
ALTER TABLE "SubmissionProof" ADD CONSTRAINT "SubmissionProof_submissionId_fkey" FOREIGN KEY ("submissionId") REFERENCES "GuardianSubmission"("id") ON DELETE CASCADE ON UPDATE CASCADE;
