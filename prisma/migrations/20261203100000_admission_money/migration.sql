-- Money taken during admission (application fee, deposit) is a payment like any other, recorded before there is a student to attach it to.
ALTER TABLE "Payment" ALTER COLUMN "studentId" DROP NOT NULL;
ALTER TABLE "Payment" ADD COLUMN "admissionApplicationId" TEXT;
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_admissionApplicationId_fkey" FOREIGN KEY ("admissionApplicationId") REFERENCES "AdmissionApplication"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "Payment_schoolId_admissionApplicationId_idx" ON "Payment"("schoolId", "admissionApplicationId");
