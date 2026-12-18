-- Support response clocks ran around the clock because Nigeria had no working hours on record. Give it Monday to Friday,
-- 08:00 to 17:00 Lagos time and the public holidays that fall on the same date every year (the moveable ones, such as
-- Eid and Easter, change each year and are added by a person). Only where nothing has been set: an existing choice is kept.
UPDATE "CountryProfile"
SET "timeZone" = 'Africa/Lagos',
    "workStart" = '08:00',
    "workEnd" = '17:00',
    "workDays" = ARRAY[1, 2, 3, 4, 5],
    "supportHours" = COALESCE("supportHours", '08:00–17:00 WAT, Mon–Fri'),
    "holidayDates" = ARRAY['2026-12-25', '2026-12-26', '2027-01-01', '2027-05-01', '2027-06-12', '2027-10-01', '2027-12-25', '2027-12-26']
WHERE "country" = 'Nigeria'
  AND "workStart" IS NULL
  AND "workEnd" IS NULL
  AND "timeZone" IS NULL
  AND cardinality("holidayDates") = 0;

-- A curriculum with fewer subjects than a school can adopt (a test template such as "DERA CURRICULM") should not be on offer.
-- It is archived, not deleted: schools that already took it keep their copy, and it stays on record.
UPDATE "CurriculumTemplate"
SET "lifecycle" = 'ARCHIVED', "isActive" = false
WHERE "lifecycle" = 'ACTIVE'
  AND cardinality("subjects") < 6;
