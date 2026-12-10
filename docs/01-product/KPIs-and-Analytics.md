# KPIs, Success Metrics & Analytics Plan

> **Jira Traceability**: `QM-5` (Insights, QA & v0.1.0 Launch), `QM-16` (Build service provider Insights tab and event tracking)

---

## 1. North Star & Product KPIs

| Category | Metric | Target (MVP) |
| :--- | :--- | :--- |
| **Activation** | % of registered `SERVICE_PROVIDER`s who create a location & serve ≥1 queue entry | ≥ 60% |
| **Efficiency** | Average queue intake time for `OPERATOR` walk-in entry (`name, gender, age, number`) | < 20 seconds |
| **User Value** | % of `USER`s who arrive & complete appointment after receiving SMS/WhatsApp notification | ≥ 80% |
| **Reliability** | API p95 latency for queue position & status updates | < 300 ms |
| **Quality** | Automated test coverage on core queue state transitions & RBAC | ≥ 80% |

---

## 2. Event Tracking Plan

Core domain events to emit (can be wired to PostHog / GA4 / Amplitude in `QM-16`):

| Event Name | Actor | Properties |
| :--- | :--- | :--- |
| `user_registered` | Any | `role` (`USER` \| `OPERATOR` \| `SERVICE_PROVIDER`) |
| `location_created` | `SERVICE_PROVIDER` | `location_id`, `category` (`clinic`, `salon`, `hospital`, etc.) |
| `queue_joined` | `USER` | `location_id`, `entry_type` (`ONLINE`) |
| `walkin_added` | `OPERATOR` \| `SERVICE_PROVIDER` | `location_id`, `entry_type` (`WALK_IN`), `operator_absent` (`bool`) |
| `notification_sent` | System | `channel` (`PUSH` \| `SMS` \| `WHATSAPP`), `queue_position`, `kind` (`approaching` \| `called`): the "your turn is near" alert, or the "it's your turn" message sent when the desk calls the ticket (`QM-68`, one per call). **Not emitted yet**: analytics wiring is `QM-16`. Each send is recorded today as a `NotificationLog` row with `channel` and `kind` (`APPROACHING` \| `CALLED`), from which this event can be derived |
| `appointment_completed` | `SERVICE_PROVIDER` | `location_id`, `wait_duration_sec`, `has_notes` (`bool`) |
| `appointment_cancelled` | `USER` \| `OPERATOR` | `location_id`, `reason` |

---

## 3. Insights Tab: What Each Number Means (`QM-69`)

`GET /api/v1/insights?range=7d|30d[&locationId=]` (`SERVICE_PROVIDER` only). Each figure is shown with a label that states exactly what it counts.

**Period.** The last 7 or 30 **clinic days**, today included. A clinic day runs 04:00 to 04:00 in the location's own timezone (`QueueEntry.queueDate`), so a token taken at 00:30 belongs to the day before. With "All locations", each location uses its own current day. Deleted locations are left out.

| Field | Label on the tab | Counts |
| :--- | :--- | :--- |
| `totalEntries` | "of N tokens issued" | Every token issued in the period, whatever became of it. Anonymized entries of deleted accounts are included. |
| `totalServed` | "served" | Entries that are `COMPLETED`. |
| `avgWaitMinutes` | "min average wait, from joining to being called" | Token issued (`createdAt`) to being called, averaged over timed visits (below). `null` when there are none. |
| `avgServiceMinutes` | "min average visit, from being called to done" | Being called to `completedAt`, over the same visits. |
| `timedVisitCount` | "Averages are over the N of M served visits with a recorded call and finish time." | The timed visits (below) that both averages cover. |
| `noShowRate`, `noShowCount` | "no-shows: X of the Y served or marked no-show" | `NO_SHOW` ÷ (`COMPLETED` + `NO_SHOW`). Entries still in the queue, cancelled, or expired had no turn to miss and are not in the denominator. `0` when the denominator is 0. |
| `cancelledCount` | "cancelled or removed" | `CANCELLED`: the visitor left the queue, or staff removed the entry. |
| `expiredCount` | "not served before the day ended" | `EXPIRED` (QM-62, QM-67): waiting, or called but never marked complete, when the day ended. Also an entry still active on an earlier clinic day that hasn't been closed out yet (days are closed lazily, when the desk is next opened). Never a no-show. |
| `activeCount` | "in the queue now" | `WAITING`, `NOTIFIED` or `IN_PROGRESS` on the location's current clinic day. |
| `onlineCount`, `walkInCount` | "Tokens issued: online vs walk-in" | All tokens issued, by how they were taken. The two add up to `totalEntries`. |

`totalServed + noShowCount + cancelledCount + expiredCount + activeCount = totalEntries`.

**Timed visits.** A visit is timed when it is `COMPLETED`, has a `completedAt`, and its call is on record. The call time is stored on the entry, `QueueEntry.visitStartedAt` (`QM-89`), which the database keeps on every status change, whichever code makes it ([ADR-006](../02-architecture/ADR-006-Stored-Visit-Start.md)). Insights doesn't read the audit trail, so pruning it changes no number:

- It is the move to `IN_PROGRESS` since the entry was last `WAITING`, `NOTIFIED` or `NO_SHOW`. Wait is joining (`createdAt`) to that call; visit time is that call to `completedAt`.
- An undone Start is not the call: the next Start is.
- A no-show is called when they are next seen, whether they were marked missed while waiting or mid-visit, and whether they went straight back to `IN_PROGRESS` or were brought back into the line first (original token or a new one at the end). The time they were away is wait, not visit time. Example: joined 09:30, called 10:00, marked no-show 10:05, back with the provider 11:00, done 11:10 gives a 90 minute wait and a 10 minute visit.
- Reopening a completed visit is not a new call, so the time it stayed reopened counts as visit time (at most the 10 minute reopen window plus the rest of the visit).
- A completed entry with no recorded call (for example seeded history) counts as served but is in neither average; `timedVisitCount` says how many are.

**Not `calledAt`.** `QueueEntry.calledAt` (`QM-68`) is the time behind the visitor's "it's your turn" signal, with different rules: undoing a no-show keeps it (the visitor is already at the counter, so they aren't signalled again), and undoing a Start leaves it set. Timing from it would turn the example above into a 30 minute wait and a 70 minute visit, so Insights has its own column.

**Past visits.** Visits from before `QM-89` were given the call time the audit trail recorded, by the same rule, when the column was added, so their numbers didn't change. A completed visit with no recorded call stays out of both averages.

The counts are aggregated in the database, so there is no row limit.
