-- QM-62: entries not reached before the clinic day ended. Additive (expand-only): the previous
-- API version never writes or reads this value, so it is safe to apply before the deploy.
ALTER TYPE "QueueStatus" ADD VALUE IF NOT EXISTS 'EXPIRED';
