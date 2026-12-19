-- One published price list (BA-003, BA-004).
--
-- Three plans are sold — Standard, Premium, Elite — each at its tier's rate per student per term. The row that
-- held Premium's slot was named "Trial" and priced at nothing, so a free trial was quoted at the Premium rate
-- and Premium itself never appeared in the list; the free trial is a state a school is in, not a plan anybody
-- buys, and is shown as one. Starter and NGO / Mission are retired: closed to new schools, kept for any school
-- already on one, which keeps the rate it was given.
--
-- Data only, and written so it can run twice without doing anything the second time. No school's own plan or
-- rate is touched, and no invoice is altered.

-- Premium takes the slot it belongs in. One row only, and only where nothing already holds the slug.
UPDATE "PlatformSubscriptionPlan"
   SET "name" = 'Premium', "slug" = 'premium', "lifecycle" = 'ACTIVE', "isActive" = true
 WHERE "id" = (
         SELECT "id" FROM "PlatformSubscriptionPlan"
          WHERE "plan" = 'PROFESSIONAL'
          ORDER BY "createdAt" ASC
          LIMIT 1
       )
   AND NOT EXISTS (SELECT 1 FROM "PlatformSubscriptionPlan" WHERE "slug" = 'premium');

-- Starter and NGO / Mission close to new schools. LEGACY is the lifecycle's own word for exactly that.
UPDATE "PlatformSubscriptionPlan"
   SET "lifecycle" = 'LEGACY', "isActive" = false
 WHERE "plan" IN ('BASIC', 'CUSTOM')
   AND "lifecycle" = 'ACTIVE';
