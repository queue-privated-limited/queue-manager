-- QM-215 (ADR-008): a walk-in is texted only after its visitor reads back a code at the desk.
--
-- Expand-only, safe with the app running: a nullable column on "QueueEntry" (no backfill: no walk-in
-- was ever confirmed), and two nullable columns with their indexes on "PhoneVerification", a table
-- that holds at most 48 hours of code starts, so its indexes build at once. The API version before
-- this migration neither reads nor writes any of it, so the two can deploy in either order.
--
-- The new columns and foreign keys briefly lock "QueueEntry" and "Organization". If a long
-- transaction holds one, fail the deploy job (it can be re-run) instead of queueing the desks.
SET lock_timeout = '5s';

-- AlterTable: when this walk-in's visitor confirmed its phone. Null on every online ticket.
ALTER TABLE "QueueEntry" ADD COLUMN "phoneVerifiedAt" TIMESTAMP(3);

-- AlterTable: the ticket a WALK_IN code is for, and the organization whose daily budget it uses.
ALTER TABLE "PhoneVerification" ADD COLUMN "queueEntryId" TEXT, ADD COLUMN "organizationId" TEXT;

-- CreateIndex
CREATE INDEX "PhoneVerification_queueEntryId_createdAt_idx" ON "PhoneVerification"("queueEntryId", "createdAt");

-- CreateIndex
CREATE INDEX "PhoneVerification_organizationId_createdAt_idx" ON "PhoneVerification"("organizationId", "createdAt");

-- AddForeignKey: SetNull, so deleting a ticket or an organization keeps the rows the per-phone and
-- global caps count.
ALTER TABLE "PhoneVerification" ADD CONSTRAINT "PhoneVerification_queueEntryId_fkey" FOREIGN KEY ("queueEntryId") REFERENCES "QueueEntry"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PhoneVerification" ADD CONSTRAINT "PhoneVerification_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE SET NULL ON UPDATE CASCADE;
