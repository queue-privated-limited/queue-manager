-- QM-81 (ADR-007): clinics are hidden from visitors until the founder approves them.
-- Expand-only: a new enum and new columns with a default. The previous API version neither reads
-- nor writes them, so this is safe to apply before the deploy (the release migrates, then deploys).
-- A clinic the previous version creates after this runs gets the default, PENDING: it stays
-- visible while that version serves, is hidden once this release is live, and shows in the
-- founder's `review-clinics list` (no founder email was sent for it).

CREATE TYPE "OrganizationReviewStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'SUSPENDED');

ALTER TABLE "Organization"
  ADD COLUMN "reviewStatus" "OrganizationReviewStatus" NOT NULL DEFAULT 'PENDING',
  ADD COLUMN "reviewedAt" TIMESTAMP(3),
  ADD COLUMN "reviewReasonCode" TEXT,
  ADD COLUMN "reviewNote" VARCHAR(500);

CREATE INDEX "Organization_reviewStatus_idx" ON "Organization"("reviewStatus");

-- Every clinic that exists now is approved, so nothing already listed disappears, and the change
-- is recorded once in the audit log: how many clinics, with no names or other free text.
WITH approved AS (
  UPDATE "Organization"
  SET "reviewStatus" = 'APPROVED', "reviewedAt" = CURRENT_TIMESTAMP
  RETURNING id
)
INSERT INTO "AuditLog" ("id", "actorId", "action", "entityType", "entityId", "metadata", "createdAt")
SELECT
  'qm81_backfill_' || md5(clock_timestamp()::text),
  NULL,
  'ORG_REVIEW_BACKFILLED',
  'Organization',
  'all',
  jsonb_build_object('count', count(*), 'to', 'APPROVED', 'by', 'migration'),
  CURRENT_TIMESTAMP
FROM approved;
