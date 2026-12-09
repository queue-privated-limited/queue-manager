-- QM-68: signal "you're being called" once per call, and tell the two alert kinds apart.
-- Additive (expand-only): a new enum, a nullable column and a column with a default. The previous
-- API version never reads them; its NotificationLog inserts get APPROACHING, which is all it sends.
CREATE TYPE "NotificationKind" AS ENUM ('APPROACHING', 'CALLED');

ALTER TABLE "QueueEntry" ADD COLUMN "calledAt" TIMESTAMP(3);

ALTER TABLE "NotificationLog" ADD COLUMN "kind" "NotificationKind" NOT NULL DEFAULT 'APPROACHING';
