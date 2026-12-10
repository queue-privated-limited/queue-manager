# ADR-006: A Stored Visit Start for Insights, Kept by a Database Trigger (`QM-89`)

> **Status**: Accepted
> **Date**: 2026-12-11

---

## Context

Insights' average wait (joining to being called) and average visit (being called to done) need each served visit's call time. Since QM-69 they derived it from the status-change audit rows (`AuditLog` with `metadata.to = 'IN_PROGRESS'`): the first move to `IN_PROGRESS` since the entry was last moved to `WAITING`, `NOTIFIED` or `NO_SHOW`. So pruning the audit trail, or a new status write that forgets its audit row, would silently change the numbers.

QM-68 (v0.9.0) already added `QueueEntry.calledAt`, but for the "it's your turn" signal, and its rules differ from the timing rule:

| Move | `calledAt` (signal) | Timing rule |
| :--- | :--- | :--- |
| Call: `WAITING`/`NOTIFIED` → `IN_PROGRESS` | new time | new time |
| Undo a no-show: `NO_SHOW` → `IN_PROGRESS` | kept (the visitor is at the counter, no new signal) | new time (time away is wait, not visit) |
| Undo a Start: `IN_PROGRESS` → `WAITING`/`NOTIFIED` | kept | ended: the next call counts |
| No-show: → `NO_SHOW` | kept | ended |
| Reopen: `COMPLETED` → `IN_PROGRESS` | kept | kept |

Using `calledAt` would change the numbers of every no-show seen later (the QM-69 example: joined 09:30, called 10:00, no-show 10:05, back 11:00, done 11:10 is a 90 minute wait and 10 minute visit; `calledAt` would give 30 and 70). Changing `calledAt`'s rules instead would re-signal a visitor already at the counter. They are two facts, so they get two columns.

## Decision

1. **A new nullable column, `QueueEntry.visitStartedAt`**: when the visit Insights times began. Insights (`lib/insights/query.ts`) reads it for `COMPLETED` entries with a `completedAt`, and no longer reads `AuditLog`.
2. **A `BEFORE UPDATE OF status` trigger keeps it** (`QueueEntry_track_visit_start`, function `queue_entry_track_visit_start`), on every status change, whatever code makes it:
   - to `IN_PROGRESS` from `WAITING`, `NOTIFIED` or `NO_SHOW`: the database clock (`clock_timestamp()`, stored as UTC);
   - to `WAITING`, `NOTIFIED` or `NO_SHOW`: cleared;
   - any other change: kept.

   This is the QM-69 audit rule applied as each change happens, so the two agree on every history the desk routes audit; a status change that never wrote an audit row is now timed too. The trigger runs on updates only: an entry inserted already `IN_PROGRESS` or `COMPLETED` (today only seed data; every app path inserts `WAITING`) gets no time.
3. **The migration backfills** past entries from the audit history with the same rule, after the trigger exists, skipping rows the trigger has already set or that are back in the line. Past visits keep the times Insights showed for them.
4. **Expand-only, safe with the app running**: the nullable column needs no table rewrite (the migration sets a 5 second `lock_timeout`, so a blocked lock fails the deploy job rather than stalling the desk), and the previous API version neither reads nor writes it. Because the trigger fills the column for every status change, visits called by the previous version between the migration and the deploy are timed too; there is no gap to backfill later and no contract step.
5. The audit rows are still written: they are the desk's record of who did what. Nothing in Insights depends on them.

## Alternatives considered

- **Reuse `calledAt`.** Wrong numbers for no-shows seen later (table above), or a second signal to a visitor at the counter if its rules change. Rejected.
- **Set the new column in the two routes that change status** (call-next and `PATCH /queue/:id/status`), like `calledAt` and `completedAt`. Every future status write would have to remember it, which is the failure the ticket removes for the audit rows, and visits called by the previous API version during a deploy would be left without a time, needing a second backfill after each deploy. Rejected for the trigger.
- **Keep the audit-derived query and forbid pruning.** Leaves the "new path forgets its audit row" failure, and ties analytics to a log meant for accountability and retention. Rejected.

## Consequences

- The Prisma schema shows the column but not the trigger; `schema.prisma` and `Database-Schema.md` say the column is database-maintained, and the app must never set it.
- The call is stamped by the database clock and the completion by the API's; their clocks agree to well under a second, far below the minutes Insights reports.
- Tests: `apps/api/src/lib/insights/visit-start.db.test.ts` checks the trigger on each move and that the backfill reproduces the audit-derived numbers, also after the audit rows are deleted; `insights/route.db.test.ts` builds its fixtures through the backfill and checks the hand-computed numbers, also with the audit history deleted.
