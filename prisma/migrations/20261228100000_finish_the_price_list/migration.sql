-- Finish the published price list (BA-003, BA-004).
--
-- The December migration moved Premium into the slot the row named "Trial" had been holding, but renamed the
-- row only: it kept the trial's own description, its storage and send allowances, and its zero price. So Plans
-- showed "Premium ₦900" above the words "One full term, All Starter features, Free", and Add school quoted
-- Premium at ₦0.00. The seed was corrected at the same time, but a seed does not run on a live system.
--
-- Data only, and written so it can run twice without doing anything the second time. No school's plan or rate
-- is touched, and no invoice is altered.

UPDATE "PlatformSubscriptionPlan"
   SET "includedModules" = '{"modules":["Core modules","Guardian portal","Custom report builder"],"features":["Any size","Guardian portal","Custom report builder"]}'::jsonb,
       "storageLimitGb"  = 50,
       "emailSendsPerMonth" = 10000,
       "studentLimit"    = NULL
 WHERE "slug" = 'premium'
   AND "includedModules"::text LIKE '%Starter features%';

-- Standard carries every school below Premium now that Starter is retired, so its ceiling is not 700.
UPDATE "PlatformSubscriptionPlan"
   SET "studentLimit" = NULL
 WHERE "slug" = 'standard'
   AND "studentLimit" IS NOT NULL;

-- A retired plan is not on sale. Its stored monthly figure is history, not a price, and nothing should read it
-- as one; leaving it active is why Starter kept appearing in the list at ₦1,675.
UPDATE "PlatformSubscriptionPlan"
   SET "lifecycle" = 'LEGACY', "isActive" = false
 WHERE "plan" IN ('BASIC', 'CUSTOM')
   AND ("lifecycle" <> 'LEGACY' OR "isActive" = true);
