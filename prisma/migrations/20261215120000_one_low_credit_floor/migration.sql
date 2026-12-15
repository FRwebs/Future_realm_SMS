-- A school's low-credit floor was kept in two places: the wallet (read by Back Admin, defaulting to 50) and the school's own
-- "Warn me at" setting (read by the school's alert, defaulting to 2,000). They disagreed. The wallet now holds the one floor:
-- bring it to what the school's alert has been using, and make a new wallet start at the same 2,000.
UPDATE "NotificationWallet" AS w
SET "lowBalanceThreshold" = s."warnAt"
FROM "SchoolSubscription" AS s
WHERE s."schoolId" = w."schoolId";

UPDATE "NotificationWallet"
SET "lowBalanceThreshold" = 2000
WHERE "lowBalanceThreshold" = 50
  AND "schoolId" NOT IN (SELECT "schoolId" FROM "SchoolSubscription");

ALTER TABLE "NotificationWallet" ALTER COLUMN "lowBalanceThreshold" SET DEFAULT 2000;
