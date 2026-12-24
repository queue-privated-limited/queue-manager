-- QM-233: the walk-in sweep now also removes age, gender and visit notes, and goes back to tickets
-- whose name and phone it removed before it did that. This index holds only the walk-ins that still
-- have something to remove, so finding them stays cheap however many erased tickets there are. The
-- condition must stay the one in `dueWalkIns` (apps/api/src/lib/queue/walkInRetention.ts), or the
-- sweep can't use the index. schema.prisma names it only in a comment: declaring a partial index
-- needs a Prisma preview feature.
--
-- Additive only, and no data changes here: the API's sweep does the erasing. The API before this
-- migration ignores the index, and the sweep works without it, so the two can deploy in either order.
--
-- Building the index blocks writes to "QueueEntry" (joins, desk actions), not reads: well under a
-- second at the table's present size. If a long transaction holds the table, fail the deploy job
-- instead of queueing the desks behind the wait; likewise if the build itself takes unexpectedly
-- long. Re-running the job alone doesn't help then: follow "A migration failed" in
-- docs/03-devops/Production-Deployment.md.
SET lock_timeout = '5s';
SET statement_timeout = '15s';

CREATE INDEX "QueueEntry_walk_in_details_due_idx" ON "QueueEntry"("queueDate")
WHERE "entryType" = 'WALK_IN' AND "userId" IS NULL
  AND ("anonymizedAt" IS NULL OR "age" IS NOT NULL OR "gender" IS NOT NULL OR "notes" IS NOT NULL);

-- The connection may go on to run later migrations.
RESET statement_timeout;
