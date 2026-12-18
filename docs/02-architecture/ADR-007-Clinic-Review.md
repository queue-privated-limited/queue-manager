# ADR-007: Founder Review of New Clinics, on the Organization, by a Script (`QM-81`)

> **Status**: Accepted
> **Date**: 2026-12-11

---

## Context

Anyone can register as a clinic owner. Since QM-112 they must confirm their email first, but their clinic was then listed to visitors at once, so a fake "Apollo Clinic" could collect visitors' names and phone numbers. PRD.md assumes owners are verified. The founder decided on 2026-12-11 (QM-81) that the founder approves or rejects clinics with a founder-only script and is emailed when a clinic is waiting. There is no admin role or admin screen for now. The threat model is in the QM-81 Jira issue.

Questions this ADR answers: where approval lives, how visitors are kept out of unapproved clinics without breaking staff, and how the founder decides without an admin API.

## Decision

1. **Approval lives on `Organization`**, not on `ServiceLocation`. The founder vets the business and its owner; locations are its premises.
   - `reviewStatus` enum `PENDING | APPROVED | REJECTED | SUSPENDED`, default `PENDING`, so a clinic created by any path (including the previous API version during a deploy) fails closed.
   - `reviewedAt`, `reviewReasonCode` (a fixed list, `REVIEW_REASON_CODES` in `@qm/shared`) and `reviewNote` (at most 500 characters, shown to the owner).
   - An index on `reviewStatus`.
   - Migration `20261212090000_add_organization_review` is expand-only. It approves every clinic that existed, so nothing already listed disappears, and records that in one `ORG_REVIEW_BACKFILLED` audit row. Both seeds create approved clinics.
2. **One visitor rule**, `VISITOR_VISIBLE_LOCATION` / `isVisibleToVisitors` in `apps/api/src/lib/locations/visibility.ts`: location not deleted, clinic not deleted, clinic `APPROVED`. It is used by the visitor list (in the query, before the page limit), `GET /locations/:id`, the visitor join, the visitor stream and both alert dispatchers. A hidden location answers byte for byte like an unknown id, with the same status and body, and on join the same number of queries. So a visitor can't learn that a clinic is under review.
   - The join checks it **inside the `SELECT ... FOR UPDATE`** (`lockLocationForAdmission` in `lib/queue/locks.ts`, taken by `allocateQueueEntry` in `lib/queue/token.ts`): the locking query also reads the clinic's two columns (`FOR UPDATE OF` the location only), so the check runs before the idempotent replay and `QUEUE_CLOSED`, and a replayed or closed join of a hidden clinic can't answer differently. It is an option (`visitorJoin`) that only the visitor join route sets: walk-ins use the same function and must keep working.
3. **Staff paths ignore review status.** While pending, an owner sets up locations, invites staff and runs the desk. The only limit is 5 emailed operator invites a day for a clinic that isn't approved, so an unvetted sign-up can't send invites in bulk. `GET /auth/me` tells the owner and the clinic's operators the status, and only the owner the reason and note. The Clinic tab shows a banner from them.
4. **A script, not a route**, changes review status: `apps/api/scripts/review-clinics.ts`, run by the founder with the production `DATABASE_URL` they alone hold.
   - It refuses without an explicit `DATABASE_URL` (it reads no `.env`) and under CI. It prints the host and database name, never the URL.
   - The one exception to "refuses under CI" is the dev-only workflow of QM-132 (Consequences): `REVIEW_TARGET=dev` under GitHub Actions, and only for the database whose fingerprint (SHA-256 of the lowercased host, `/`, and the database name, as pg resolves them from the URL) is in the repository variable `DEV_DATABASE_SHA256`; a URL with a query parameter that could move the connection (`?host=`, `?port=`, ...) is refused. There `--confirm=<orgId>` stands in for the typed answer and the audit `by` is `dev-workflow`.
   - `list` only reads. `approve`, `reject` and `suspend` dry-run unless given `--apply` and the clinic's id or name typed back. `list` and every decision show each live location's name, address and time zone.
   - A change is a conditional update on the status shown, in one transaction with one audit row (`ORG_APPROVED`, `ORG_REJECTED`, `ORG_SUSPENDED`; no actor; metadata `{by, from, to, reasonCode, scriptVersion}`, no free text). If the status changed meanwhile, it exits non-zero having written nothing. A suspension first shows today's active tickets.
   - Guard tests fail if a `src/` module imports `scripts/`, writes `Organization` outside the two allowed writes (sign-up's create; account deletion clearing the note), sets a review status field, or writes `Organization` through a relation or raw SQL. Request schemas drop unknown fields, so review fields sent in a body are ignored.
5. **The founder is told by email** (`FOUNDER_REVIEW_EMAIL`), never awaited by the request:
   - after a clinic owner's sign-up confirmation commits, with the clinic's id, name, category, location count, creation time, the owner's email and a "similar name rejected or suspended before" flag;
   - when an approved clinic adds a location or changes a location's **name, address or time zone**, the fields that describe it to visitors. Each changed field also gets its own audit row with the old and new value: `LOCATION_RENAMED`, `LOCATION_ADDRESS_CHANGED`, `LOCATION_TIMEZONE_CHANGED`. A new location's `LOCATION_CREATED` row holds all three. The open switch and the alert threshold change daily and can't make a clinic pass for another, so they stay in `LOCATION_UPDATED` only.
   - Fixed subjects, everything typed by an owner HTML-escaped, no links and no phone numbers. Logs carry ids and outcome codes only.
   - **Separate budgets** (security review): new-clinic emails 10 an hour and 30 a day; location-change emails their own 10 an hour and 30 a day, and 3 an hour and 10 a day per clinic. Sign-ups can't use up the location alerts, and one clinic can't use them up for the others.
   - **The email is never the only signal**: `review-clinics list` shows the waiting clinics and, from the audit log, every location change in approved clinics since `--since` (7 days by default). A dropped email loses nothing.

## Why a script instead of an admin route or role

- An admin route is a new, internet-facing way to make any clinic visible. It would need its own role, sign-in hardening and audit; a stolen admin token or a missed check on it would undo the whole control. The script has no network surface: changing status needs the production database credentials, which only the founder holds.
- One founder reviews a handful of clinics a week. A terminal command with a dry run, a typed-back name and an audit row is enough, and it's cheap to replace with an admin screen when there is more than one reviewer.
- Costs: the founder needs a checkout and the production `DATABASE_URL` on their machine (Production-Deployment.md section 3d), and nobody but the founder can approve, including on dev.

## Accepted residual risks

1. **A location added or changed after approval is visible at once**, until the founder suspends the clinic. Mitigations: the founder is emailed each new location and each change to a name, address or time zone (old and new value), within its own budget; and `review-clinics list` shows every such change from the audit log, so the founder sees it even when the email was dropped. Recorded in code at `notifyFounderOfLocationChange` and the location routes.
2. **Open visitor streams keep receiving counts after a suspension** until they reconnect. The stream carries only "this queue changed", never patient data. Recorded at the visitor branch of `GET /queue/stream`.
3. ~~**Staff routes answer `403` for "not yours" and `404` for "doesn't exist"**~~ (pre-existing, filed separately as QM-130). Resolved by QM-130: both now get the same `404 LOCATION_NOT_FOUND` (System-Architecture.md section 2, RBAC).
4. ~~**Alert SMS text contains staff-typed patient and location names**~~ (pre-existing, filed separately as QM-129). Resolved by QM-129: SMS and WhatsApp carry fixed copy with only the token number and the count ahead, WhatsApp as approved templates with digit-only variables, so no typed name reaches them (Production-Deployment.md, "Turn alerts"). Push drops the patient's name. **Note, accepted residual risk:** push keeps the location's name, with control and format characters removed and at most 60 characters, read when the alert is sent. So a location renamed after approval (residual 1) can still appear in a push, which reaches only that clinic's own joined visitors. Recorded in code at `PushAlert` in `apps/api/src/lib/notifications/providers.ts`.
5. **Limits are kept in memory per API instance** (the founder email budgets and the pending-clinic invite cap), like every rate limit in the API until QM-72. With several instances the effective budget multiplies by the instance count.
6. **A look-alike name isn't caught.** The founder email flags a name equal to a rejected or suspended one after dropping case, accents and punctuation, but not one spelled with look-alike letters (a Cyrillic "о" in "Apоllo"). The founder sees every name and location escaped, invisible characters included, before approving.
7. **The audit row's "from" value can be stale** when two owners change the same location at the same moment: the PATCH compares against the row it read before its transaction. The "to" value and the founder email are right; only the audit trail's old value can be off.

The founder reviews what visitors will see, not just the clinic's name: visitors never see the clinic's name, only its locations. `review-clinics list` and every decision print each live location's id, name, address and time zone. A location added while the clinic is pending sends no email; it is in that listing instead. Owner-typed text is escaped for the terminal (control and invisible format characters shown as `\uXXXX`), and in the founder email line breaks become spaces and URL-like text is defanged (`https[://]example[.]com`), so a name can't forge a line or a link. The confirmation prompt names the database again (host and name, never the URL).

**Deviation from the threat model: confirming with the clinic's id.** The threat model asks for the clinic's name to be typed back before `--apply`. The script also accepts the clinic's id. A name can hold characters nobody can type (zero-width spaces, bidi controls, look-alike letters), and an impersonator would choose such a name to block an urgent suspension. The id is the founder's own copy from the escaped listing, and the prompt shows the decision, the id and the database, so typing it back is still a deliberate step.

## Consequences

- New sign-ups on dev are pending too. Seeded demo clinics are approved. Since [QM-132](https://babe8901-jira.atlassian.net/browse/QM-132), QA (people and agents) approve, reject or suspend dev clinics with the **Review a dev clinic** workflow (`.github/workflows/dev-review-clinics.yml`), which reads only the `DEV_DATABASE_URL` secret, so nobody holds a dev database credential. The script accepts that workflow only against the dev database: the URL's fingerprint, as pg resolves its host and database, must equal the repository variable `DEV_DATABASE_SHA256`. Its log is public (the repository is), so there the script prints ids, statuses, codes, counts, times and time zones only, never owner-typed text; QA identify their clinic by the `organizationId` that `GET /auth/me` returns to its owner. Production stays founder-only. How to run it: Production-Deployment.md section 3d.
- A clinic created by the previous API version between `migrate deploy` and the new API going live is `PENDING`, and no founder email was sent for it. It shows in `review-clinics list`.
- Approval takes effect at once. No cache holds the list.
- **Rolling the API back past this change re-exposes hidden clinics.** The migration stays, but the older code doesn't read `reviewStatus`, so it lists pending, rejected and suspended clinics and lets visitors join them. Before rolling back past QM-81, run `review-clinics list --status=ALL` and decide which clinics that is acceptable for; prefer fixing forward. Recorded in the rollback section of `docs/03-devops/Production-Deployment.md`.
