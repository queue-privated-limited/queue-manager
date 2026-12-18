-- QM-213: durable text-alert caps. Additive only (expand): a nullable column and two indexes, no
-- backfill. Code from before this migration neither reads nor writes the column, so the API and the
-- migration can deploy in either order.

-- AlterTable
ALTER TABLE "NotificationLog" ADD COLUMN "recipientHash" TEXT;

-- CreateIndex
CREATE INDEX "NotificationLog_recipientHash_createdAt_idx" ON "NotificationLog"("recipientHash", "createdAt");

-- CreateIndex
CREATE INDEX "NotificationLog_createdAt_idx" ON "NotificationLog"("createdAt");
