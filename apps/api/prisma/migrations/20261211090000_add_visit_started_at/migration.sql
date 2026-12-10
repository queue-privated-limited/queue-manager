-- QM-89: Insights times each visit from a stored call time instead of the status-change audit
-- rows, so pruning the audit trail, or a status write that skips its audit row, can't change the
-- numbers. ADR-006.
--
-- Expand-only, safe with the app running: a nullable column (no table rewrite), a trigger that
-- fills it on every status change whichever code makes it (the previous API version included, so
-- visits called between this migration and the deploy are timed too), and a backfill of the
-- visits called before it. The previous API version never reads the column.
--
-- Adding the column and the trigger briefly locks "QueueEntry". If a long transaction holds it,
-- fail the deploy job (it can be re-run) instead of queueing every desk request behind the wait.
SET lock_timeout = '5s';

-- When the visit being timed began: the call that led to it. Not QueueEntry."calledAt" (QM-68),
-- which drives the "it's your turn" signal: undoing a no-show doesn't signal again, but the visit
-- restarts there, and an undone call leaves "calledAt" set but clears this.
ALTER TABLE "QueueEntry" ADD COLUMN "visitStartedAt" TIMESTAMP(3);

-- The rule Insights read from the audit trail since QM-69, kept as each status change happens:
-- - a move to IN_PROGRESS from WAITING, NOTIFIED or NO_SHOW starts a visit (a call, or a no-show
--   seen when they turn up: the time away is wait, not visit);
-- - a move to WAITING, NOTIFIED or NO_SHOW (an undone Start, a no-show) ends it, so the next call
--   is the one that counts;
-- - any other move keeps it: reopening a completed visit isn't a new call.
-- UTC, like every timestamp Prisma writes.
CREATE FUNCTION "queue_entry_track_visit_start"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'IN_PROGRESS' AND OLD.status IN ('WAITING', 'NOTIFIED', 'NO_SHOW') THEN
    NEW."visitStartedAt" := clock_timestamp() AT TIME ZONE 'UTC';
  ELSIF NEW.status IN ('WAITING', 'NOTIFIED', 'NO_SHOW') THEN
    NEW."visitStartedAt" := NULL;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "QueueEntry_track_visit_start"
  BEFORE UPDATE OF status ON "QueueEntry"
  FOR EACH ROW
  WHEN (OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION "queue_entry_track_visit_start"();

-- Backfill: the same rule over the audit history (the first move to IN_PROGRESS since the entry
-- was last moved to WAITING, NOTIFIED or NO_SHOW), so every past visit keeps the times Insights
-- showed for it. It runs after the trigger exists and skips rows the trigger has already set or
-- that are back in the line, so a status change made meanwhile is never overwritten with an older
-- time. Entries with no recorded call stay NULL: served, but in neither average, as before.
-- (apps/api/src/lib/insights/visit-start.db.test.ts runs this statement, "WITH moves" to ";".)
WITH moves AS (
  SELECT a."entityId" AS id, a."createdAt" AS at, a.metadata->>'to' AS "to"
  FROM "AuditLog" a
  WHERE a."entityType" = 'QueueEntry'
),
last_back AS (
  SELECT id, max(at) AS at
  FROM moves
  WHERE "to" IN ('WAITING', 'NOTIFIED', 'NO_SHOW')
  GROUP BY id
),
started AS (
  SELECT m.id, min(m.at) AS at
  FROM moves m
  LEFT JOIN last_back b ON b.id = m.id
  WHERE m."to" = 'IN_PROGRESS' AND m.at > COALESCE(b.at, '-infinity'::timestamp)
  GROUP BY m.id
)
UPDATE "QueueEntry" e
SET "visitStartedAt" = s.at
FROM started s
WHERE e.id = s.id
  AND e."visitStartedAt" IS NULL
  AND e.status NOT IN ('WAITING', 'NOTIFIED', 'NO_SHOW');
