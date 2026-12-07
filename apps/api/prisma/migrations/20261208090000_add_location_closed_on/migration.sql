-- QM-67: the queue day a location was closed for with "Close day" (the location's own date).
-- Additive (expand-only): a nullable column the previous API version never reads or writes, so it
-- is safe to apply before the deploy. NULL means the day was not closed.
ALTER TABLE "ServiceLocation" ADD COLUMN "closedOn" DATE;
