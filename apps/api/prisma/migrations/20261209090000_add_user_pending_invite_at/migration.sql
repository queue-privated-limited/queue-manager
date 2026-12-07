-- QM-67: when an operator was invited and has not set a password yet. Cleared once they do.
-- Additive (expand-only): a nullable column the previous API version never reads or writes, so it
-- is safe to apply before the deploy. NULL (every existing account) means no invite is pending.
ALTER TABLE "User" ADD COLUMN "pendingInviteAt" TIMESTAMP(3);
