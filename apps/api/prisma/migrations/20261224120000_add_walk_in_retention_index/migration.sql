-- QM-228: the sweep that removes a walk-in's name and phone 90 days after the visit runs after desk
-- actions; this index lets it find the due tickets without reading all of "QueueEntry".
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

-- CreateIndex
CREATE INDEX "QueueEntry_entryType_anonymizedAt_queueDate_idx" ON "QueueEntry"("entryType", "anonymizedAt", "queueDate");

-- The connection may go on to run later migrations.
RESET statement_timeout;
