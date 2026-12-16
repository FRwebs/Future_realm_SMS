-- AlterTable
-- A school's registration number was accepted as any text in any country, so a Ghanaian school could be
-- saved with something that only means anything in Nigeria. The format belongs with the country, next to
-- its phone pattern, rather than hard-coded: a format nobody has recorded is not guessed at.
ALTER TABLE "CountryProfile" ADD COLUMN "registrationPattern" TEXT;
ALTER TABLE "CountryProfile" ADD COLUMN "registrationExample" TEXT;
