-- Arms deleted before today kept their subject-arms active, so they went on counting.
UPDATE "ClassSubject" SET "isActive" = false
WHERE "isActive" = true AND "classId" IN (SELECT "id" FROM "ClassRoom" WHERE "deletedAt" IS NOT NULL);
