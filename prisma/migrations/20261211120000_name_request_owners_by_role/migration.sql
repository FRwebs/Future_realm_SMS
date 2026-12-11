-- A family's request names who has it. Before, a School Owner or Principal could be written down as "Proprietor";
-- name each by the role the person actually holds, as every other screen does.
UPDATE "GuardianSubmission" AS g
SET "ownerRole" = CASE u."role"::text
    WHEN 'SCHOOL_OWNER' THEN 'School Owner'
    WHEN 'PROPRIETOR' THEN 'Proprietor / Proprietress'
    WHEN 'PRINCIPAL' THEN 'Principal'
  END
FROM "User" AS u
WHERE u."id" = g."ownerUserId"
  AND u."role"::text IN ('SCHOOL_OWNER', 'PROPRIETOR', 'PRINCIPAL')
  AND g."ownerRole" IN ('Proprietor', 'Principal', 'School Owner');
