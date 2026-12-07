-- QM-67: the organization an OPERATOR account belongs to (the one that invited it). Only that
-- organization may assign the account to its locations. It is a fact about the account, so it
-- does not change when an assignment goes inactive or a location is deleted.
-- Additive (expand-only): a nullable column the previous API version never reads or writes, so it
-- is safe to apply before the deploy. NULL means "not an operator" or "owner not recorded".
ALTER TABLE "User" ADD COLUMN "operatorOrganizationId" TEXT;

ALTER TABLE "User" ADD CONSTRAINT "User_operatorOrganizationId_fkey"
  FOREIGN KEY ("operatorOrganizationId") REFERENCES "Organization"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Backfill from every assignment the account has ever had: inactive ones and ones at deleted
-- locations count too. An operator whose assignments are all with one organization belongs to
-- it. One with assignments at several organizations (possible before this change) or with none
-- is left NULL: nobody can claim it by invite, and its existing assignments keep working.
-- The API applies the same rule to an account it finds without an owner, which covers accounts
-- the previous API version creates between this migration and the deploy.
UPDATE "User" AS u
SET "operatorOrganizationId" = owned."organizationId"
FROM (
  SELECT lo."userId", MIN(l."organizationId") AS "organizationId"
  FROM "LocationOperator" AS lo
  JOIN "ServiceLocation" AS l ON l."id" = lo."locationId"
  GROUP BY lo."userId"
  HAVING COUNT(DISTINCT l."organizationId") = 1
) AS owned
WHERE u."id" = owned."userId" AND u."role" = 'OPERATOR' AND u."operatorOrganizationId" IS NULL;
