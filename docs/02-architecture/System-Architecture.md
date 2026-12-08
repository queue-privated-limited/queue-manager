# System Architecture — Queue Manager (`QM`)

> **Jira Traceability**: `QM-1` (Foundation & Engineering Setup), `QM-2` (Auth, Onboarding & RBAC), `QM-9`

---

## 1. High-Level Architecture

```text
[ Expo Mobile App (iOS / Android) ] ◄── shared types/Zod ──► [ packages/shared ]
   │  (USER | OPERATOR | SERVICE_PROVIDER)
   │  HTTPS + Bearer JWT (/api/v1/*)
   ▼
[ Next.js / Node API Server (apps/api) ]
   ├── Auth, Rate-Limit & RBAC Middleware (JWT verify + Role & Tenant guard)
   └── /api/v1/* Route Handlers
         ├── GET /api/v1/health (liveness: Render health check, deploy check; no DB)
         ├── GET /api/v1/health/ready (readiness: SELECT 1 within 8s, else 503; uptime monitor, QM-66)
         ├── POST /api/v1/health/error-test (throws on purpose to prove errors reach Sentry; 404 unless SENTRY_TEST_TOKEN matches, QM-66)
         ├── Auth Service (Register, Invite Operator, Login, Refresh, Forgot Password)
         ├── Queue Engine (Idempotent Join, Walk-in Add, Next/Call, Complete + Notes)
         ├── Insights Service (served, wait and visit time, no-show rate per clinic day)
         └── Notification Dispatcher (Expo Push / SMS / WhatsApp + NotificationLog)
               │
               ▼
         [ PostgreSQL (Prisma) ] + [ Expo Push / SMS / WhatsApp Provider ]
```

---

## 2. Security, RBAC & Onboarding Guardrails

- **Public Self-Registration**: Only `USER` and `SERVICE_PROVIDER` (creates an `Organization`, subject to verification) can self-register. **`OPERATOR` accounts are invite-only**—created/invited by an `Organization` `SERVICE_PROVIDER` and bound via `LocationOperator` (preventing unauthorized walk-in/queue access).
- **Operator management (QM-67)**: only the `SERVICE_PROVIDER` whose organization owns the location may invite, list or remove its operators (`401`; `403 FORBIDDEN` for operators, visitors and other providers; `404 LOCATION_NOT_FOUND`). There is no shared temporary password.
  - **Invite**: `POST /auth/invite-operator`, body `{ locationId, name, email }`, returns `201 { operator: { id, name, email, status }, locationId, outcome }`. The response never contains the set-password link or its token.
    - No account for the email: an `OPERATOR` is created with a password nobody knows and `User.pendingInviteAt` set, and a set-password link is emailed (`outcome: INVITE_SENT`). The link is a `PasswordResetToken` (stored as a hash) valid for **72 hours** and **single-use**; it opens the web app's `/reset-password?token=…&invite=1` and is spent by `POST /auth/reset-password`, which also clears `pendingInviteAt`. The email carries no text typed by a user (not the clinic or location name), so it can't be used to send someone's own words to any inbox.
    - An operator who has not set a password yet (link expired, lost or not delivered): every earlier link is retired and a fresh 72-hour link is emailed.
    - If the email can't be sent, the operator is still added, the outcome is `INVITE_NOT_SENT`, and the link nobody received is retired (that link only: one the invitee asked for themselves in the meantime keeps working), so the operator lists as `INVITE_EXPIRED` until a new link is sent.
    - An operator who already has a password and works only for this organization: assigned to the location, or reactivated after a removal (`outcome: ASSIGNED`). Nothing is emailed and the password is not touched.
    - Refused with `409`, and the account is never converted or taken over: `ROLE_CONFLICT` (the email belongs to a visitor or a clinic owner), `OPERATOR_AT_ANOTHER_CLINIC` (the operator account does not belong to this organization, see **Ownership** below), `ALREADY_OPERATOR` (already active here with a password), `ACCOUNT_DELETED`, `INVITE_IN_PROGRESS` (two invites for the same new address at once).
    - **Ownership**: an operator account belongs to the organization that invited it, recorded in `User.operatorOrganizationId` when the invite creates the account. Only that organization may assign it to its locations. Ownership is a fact about the account: it does not change when an assignment goes inactive, when the operator is removed everywhere, or when a location is deleted (or later restored), so another clinic never gains a login it did not create and a mistyped address can't hand a stranger access. Someone changing clinics uses another address or deletes their operator account first.
      - An account with no recorded owner (created before this column, or by the previous API version during a deploy) takes it from every assignment it has ever had, inactive ones and ones at deleted locations included: all with one organization means it belongs there, and the invite records that. With no assignment at all, or assignments at several organizations, nobody may claim it by invite; its existing assignments keep working. The migration backfills with the same rule.
      - Staff access checks it too: an assignment only works at a location of the organization the account belongs to (`workingAssignmentWhere`, used by `verifyLocationStaffAccess` and `GET /queue/locations`), so a stray assignment row never opens another clinic's queue. An account with no recorded owner is judged on the assignment alone.
      - Seeds: the production seed stops if its desk address already belongs to another account or clinic; the dev seed, whose demo addresses are reserved, makes the account its clinic's and removes any assignment at another clinic.
      - Accounts that already had assignments at several organizations before this change stay without an owner and keep those assignments; they need a person to decide. Find them with `SELECT lo."userId" FROM "LocationOperator" lo JOIN "ServiceLocation" l ON l.id = lo."locationId" GROUP BY 1 HAVING COUNT(DISTINCT l."organizationId") > 1;`
    - Limits: 20 per IP per minute, 30 per owner per hour, and 5 per invited address per hour (`429 RATE_LIMITED`).
    - The account is re-read and checked inside the transaction under its row lock (`lockUserRow`, also taken by reset-password, forgot-password, removal and account deletion, always before the account's tokens), so an invite racing a password set or another invite can't leave two working links or one operator in two organizations. Forgot-password re-reads the account under the lock before storing a link, so an account deleted at that moment still gets the uniform `200`.
    - **One writer for the password column**: `User.passwordHash` is written only through `lib/auth/accountPassword.ts` (register, reset-password, the invite and both seeds). A known password always clears `pendingInviteAt` and, on an existing account, retires every outstanding set-password link; only an invite writes a password nobody knows, together with `pendingInviteAt`. "Has a password its holder knows" and "invite pending" therefore can't disagree, which removal relies on (below). `accountPassword.test.ts` fails if the column is written anywhere else.
  - **List**: `GET /locations/:id/operators` returns `{ operators: [{ id, name, email, status }] }` for the assignments that work (active, and the account belongs to this organization or has no recorded owner: the same rule as staff access), by name. `status` is `ACTIVE` (password set), `INVITE_PENDING` (an unused link that still works) or `INVITE_EXPIRED` (no working link; invite again).
  - **Remove**: `DELETE /locations/:id/operators/:userId` returns `{ removed: true }`, or `404 OPERATOR_NOT_FOUND` when they are not an active operator there. In one transaction it sets `LocationOperator.isActive = false`, revokes all of the user's refresh tokens (signed out everywhere, also for their other locations), and writes an `OPERATOR_REMOVED` audit row (`entityId` `<locationId>:<userId>`, no email). An account that never set a password and has no working assignment left is deleted in the same transaction (its link dies with it and the address is free to register); an account with a password is never deleted here. "Working" is `workingAssignmentWhere`: active, at a location that is not deleted, in the account's own organization, so an assignment at a deleted location does not keep an unused account and its link alive. Assignments are not deactivated when a location is deleted; a restored location gets its staff back. The deletion is the ordinary account deletion (`deleteAccountData`): the invitee's email is scrubbed from the `OPERATOR_INVITED` audit row and an `ACCOUNT_DELETED` row is written. The handler looks for the active assignment before it locks the account, so a caller can't hold a lock on an account that is not their location's operator; the update under the lock is what decides.
  - **Access ends at once**: every staff check (`verifyLocationStaffAccess`, `GET /queue/locations`) reads `isActive` from the database on each request, so a removed operator gets `403` even while their 15-minute access token is still valid. Their open `GET /queue/stream` for that location receives `event: access.revoked` and is closed: immediately when the removal is handled by the same server, and otherwise at the stream's access re-check, which runs every 25 seconds for staff streams. If that check itself fails (database unreachable) the stream ends without `access.revoked` and the client's reconnect gets the real answer. On `access.revoked` or a `403` whose error code is `FORBIDDEN` (any other `403`, such as a proxy's, is retried like any failure) the app reloads the operator's locations. If the location is no longer among them it stops reconnecting, moves to another location or the empty state, and says "You no longer have access to …" until the operator picks another location or the location is theirs again. If it is still assigned, or the reload failed, it keeps reconnecting with backoff.
- **Rate Limiting**: Enforce strict IP + user rate limits on `/api/v1/auth/*` (brute-force protection) and queue/notification triggers (anti-SMS-pumping protection).
  - **Client IP (QM-34)**: comes only from the trusted proxy header (`CF-Connecting-IP` on Render, which sits behind Cloudflare; override with `TRUSTED_CLIENT_IP_HEADER`). Never use `X-Forwarded-For`, because Render keeps client-supplied entries in it. If the trusted header is missing or malformed, the IP is treated as `unknown`.
  - **IPv6**: clients are keyed on their /64 (one host controls the whole prefix). IPv4-mapped addresses count as IPv4.
  - **Login**: only failed attempts count. There are 10 per (account, IP) per 15 min, plus an account-wide backstop of 100 per hour. A correct password never uses the budget, and the 429 is the same for unknown emails. This stops brute force without letting an attacker lock the owner out from their own IP.
  - **Forgot-password**: past 5 per email per hour, no new reset is sent, but the same generic 200 is returned. The owner's earlier link keeps working and no lockout is revealed. Authenticated writes key on the user ID.
  - **Memory**: expired limiter buckets are swept every minute.
- **Account Deletion (QM-50)**: `DELETE /api/v1/auth/me` with `{ password }`, 5 attempts per user per 15 min. In one transaction it cancels active entries, wipes name, phone, notes, age and gender from the user's queue entries (`anonymizedAt` set, `patientName` = "Deleted user"), clears alert-log error text and provider IDs, deletes the `User` (tokens, `LocationOperator` rows and provider profile cascade; entries and audit rows keep their row with the link set to null), and writes an `ACCOUNT_DELETED` audit row with no personal data. The public `/delete-account` page is the Play account-deletion URL.
- **Idempotency & Duplicate Guard**: Online queue joins accept an `idempotencyKey` and reject duplicate active entries (`WAITING | NOTIFIED | IN_PROGRESS`) for the same `(userId, locationId, queueDate)`.

### RBAC Matrix

| Capability | `USER` | `OPERATOR` | `SERVICE_PROVIDER` |
| :--- | :---: | :---: | :---: |
| Register (`USER` / `SERVICE_PROVIDER`) / Login / Profile | ✅ | ✅ | ✅ |
| Invite / Manage `OPERATOR`s for Owned Locations | ❌ | ❌ | ✅ |
| Select Service Location & Join Queue | ✅ | ❌ | ❌ |
| View Own Queue Position | ✅ | ❌ | ❌ |
| View Full Location Queue *(assigned location only)* | ❌ | ✅ | ✅ |
| Add Walk-in User (`name, gender, age, number`) | ❌ | ✅ | ✅ *(when operator absent)* |
| Call Next / Complete Appointment / Add Operational Notes | ❌ | ❌ | ✅ |
| View `Insights` Tab | ❌ | ❌ | ✅ |
| Delete Own Account (`DELETE /api/v1/auth/me`, password re-entered) | ✅ | ✅ | ❌ *(by email, so the clinic isn't orphaned)* |

---

## 3. Queue State Machine

Each `QueueEntry` transitions through a deterministic lifecycle:

```text
WAITING ──▶ NOTIFIED ──▶ IN_PROGRESS ──▶ COMPLETED
   │            │              │
   ├────────────┼──────────────┼──▶ CANCELLED / NO_SHOW
   └────────────┴──────────────┴──▶ EXPIRED (the queue day ended first, QM-62)

Desk reversals, same queue day only (QM-64):
IN_PROGRESS ──▶ WAITING / NOTIFIED      undo Start
NO_SHOW     ──▶ WAITING / NOTIFIED      bring back (original token ≤ 30 min, else new token at the end)
NO_SHOW     ──▶ IN_PROGRESS             undo a no-show taken mid-visit
COMPLETED   ──▶ IN_PROGRESS             reopen, within 10 minutes
```

- **`EXPIRED` (QM-62)** is terminal and is not a no-show; insights count it separately (`expiredCount`). It was added in its own release *before* any code writes it, because the Prisma client of an older API version rejects enum values it doesn't know. That is expand/contract for enum values.

- **Position Calculation**: Ordered by `(tokenNumber ASC)` per `(locationId, queueDate)` where `queueDate` uses `ServiceLocation.timezone`.
- **Live updates (QM-14, QM-90, QM-91)**: `GET /queue/stream?locationId=...` is a server-sent event stream. It sends `connected` (`{ locationId, locationIds }`), `queue.updated` (`{ type, locationId, reason, timestamp }`: which queue changed, why and when, never anything about a patient), `ping` every 25 seconds, and for staff `access.revoked`. The client re-reads its own data (`/queue/my` or `/queue/live`) on each update; the stream carries no queue data.
  - **Who may listen**: a `USER` may name `locationId` up to 10 times (`QUEUE_STREAM_MAX_LOCATIONS`), one per clinic. Each must be a location that exists (the check a single location always had, made for all of them in one query); one that is gone is left out, and the answer is `404 LOCATION_NOT_FOUND` only when none exists. More than 10 is `400 VALIDATION_ERROR`. Staff streams take exactly one location (`400` for more), checked with `verifyLocationStaffAccess` as before. 30 connections per user and IP per minute (`429`).
  - **What the visitor's app listens to** (`watchedLocationIds`): every clinic where the visitor holds an active ticket, and every clinic where a visit ended recently (queue date today or yesterday), because the desk can undo an ending (bring back a no-show, reopen a completed visit). One stream covers all of them and is reopened when the set changes.
  - **When the app re-reads** (`liveSync`): on every `queue.updated`; when the stream connects; when the app returns to the foreground or the browser reports the network is back; and on a timer, every 60 seconds while the stream is live and every 15 seconds while it is not. The timer is the bound on how stale a ticket can get when an update was missed, for example while a stream is still attached to a server that is shutting down during a deploy. Re-reads never overlap: those asked for while one is running become one more.
  - **The public clinic list** (`eventTouchesClinicList`): re-read, with the tickets, only on a `queue.updated` from a clinic where the visitor holds an active ticket, which is what happened before QM-90. Updates from clinics listened to only because a visit ended there, and every catch-up and periodic re-read, read the visitor's tickets alone. A visitor with active tickets at two clinics does re-read the list on updates from both; reducing that is QM-102.
  - **A broken stream**: a stream that ends or fails is retried after 1, 2, 4, 8 and then every 10 seconds, counted from when the attempt fails. An attempt against an unreachable server takes about 3 more seconds, because every read through `apiFetch` is tried three times (QM-70). A refusal (`4xx`) is retried after 60 seconds; `404` (none of the locations exists any more) shows no "Reconnecting" banner. A stream with no data for 45 seconds (pings are 25 seconds apart), or a connection with no answer for 45 seconds, is closed and retried. The stream request has no response deadline (QM-70); the re-reads are ordinary requests and have one.
  - **Native streaming**: the Android and iOS apps read the stream too. Expo SDK 58 installs its own `fetch` as the global one (`expo/src/winter/runtime.native.ts`), which answers as soon as the response headers arrive and delivers the body as it comes, unlike React Native's own `fetch`, which answers only when a response ends. The app does not assume this: it treats a runtime as streaming once a response gives it a readable body. If the first connection on native gets no answer in 45 seconds, the app stops opening streams and re-reads every 15 seconds instead, trying a stream once more each time it returns to the foreground. So a build that falls back to React Native's `fetch` (`EXPO_PUBLIC_USE_RN_FETCH`) polls, and does not open and abandon streams.
  - **A re-read that hangs**: one that has not finished after 60 seconds no longer holds up the next.
  - **Network back**: in a browser the `online` event re-reads at once and replaces the stream, since a connection from before the drop may be dead without showing it. Native apps have no network-change event (that needs a native module the app does not ship), so there the retries above are what notice: about 10 to 13 seconds at worst when the connection failed visibly, and up to 45 seconds when it died silently, with the tickets re-read every 15 seconds meanwhile once the stream is known to be down.
- **Desk undo and remove (QM-64)**: same queue day only, each audited as `QUEUE_STATUS_REVERSED`:
  - `IN_PROGRESS → WAITING`: undo Start. Someone already alerted goes back to `NOTIFIED`.
  - `NO_SHOW → IN_PROGRESS`: undo a no-show marked mid-visit.
  - `NO_SHOW → WAITING` (bring back): within **30 minutes** of being marked missed (`updatedAt`), the patient keeps their original token (`NOTIFIED` if already alerted). After that, only `placement: "end"` is accepted: a new token at the end of today's line (allocated under the same location-row lock as joins), with `notifiedAt` cleared so they're alerted again (the audit row keeps `fromTokenNumber`). A deleted visitor's anonymized entry is never reactivated or listed as missed. This keeps it fair to everyone who waited meanwhile.
  - `COMPLETED → IN_PROGRESS`: within 10 minutes; `completedAt` is cleared.
  - Staff can also remove an active entry made by mistake (`→ CANCELLED`, `QUEUE_ENTRY_REMOVED_BY_STAFF` with a `reason`). The visitor sees a neutral "Ticket cancelled".
  - The client sends `expectedStatus` (the status it last saw). `/queue/live` lists today's no-shows (`missed`, with `missedAt`) for the desk's "Bring back" / "Add to end of line".
  - `PATCH /queue/:id/status` errors (all `409`): `STATUS_CHANGED` (another desk moved the entry first, or `expectedStatus` differs), `ALREADY_IN_QUEUE` (the visitor has rejoined, so reactivating would give them two live tickets), `NOT_TODAY`, `UNDO_WINDOW_PASSED`, `BRING_BACK_WINDOW_PASSED`, `INVALID_TRANSITION`. `reason` is accepted only with `CANCELLED` (`400` otherwise).
- **Queue day (QM-62)**: a location's queue day runs **04:00 to 04:00 local** (`QUEUE_DAY_START_HOUR`), so a clinic running past midnight keeps its queue; tokens taken 00:00–04:00 belong to the previous day.
- **Walk-in intake (QM-65)**: `POST /queue/walk-in` takes an optional `idempotencyKey`, one per desk submission and scoped to the staff member. A retry returns the same entry with `200` and isn't published again. `phoneNumber` is optional (stored as `""`) unless `smsConsent` is on. If the phone already has an active token at this location today, it returns `409 DUPLICATE_PHONE` with `details.tokenNumber`, and the desk can resend with `allowDuplicatePhone: true` (for example, a family sharing a phone). The desk shows the issued token prominently and announces it.
- **Day close (QM-62)**: active entries (`WAITING`, `NOTIFIED`, `IN_PROGRESS`) from an earlier queue day become `EXPIRED`. This runs lazily, with no cron, at the start of the desk view, call-next, a join or walk-in (inside its transaction), and a visitor's `/queue/my`. The update and its `QUEUE_DAY_EXPIRED` audit row are atomic, and live views refresh after commit. Deleting a location expires its active entries in the delete transaction, with an audit row. A patient still `IN_PROGRESS` at 04:00 is expired too. Visitors see "Your token N at X closed before you were served."
- **Close day and Reopen (QM-67)**: `POST /queue/close-day` and `POST /queue/reopen`, body `{ locationId }`, for an `OPERATOR` assigned to the location or the `SERVICE_PROVIDER` that owns it (`401`, `403 FORBIDDEN`, `404 LOCATION_NOT_FOUND`, `400 VALIDATION_ERROR`, `429 RATE_LIMITED`).
  - Close day sets `ServiceLocation.closedOn` to the location's current queue day and, in the same transaction and under the location-row lock joins use, turns today's `WAITING` and `NOTIFIED` entries into `EXPIRED`. The patient `IN_PROGRESS` is left alone. It returns `{ location, expired }` and writes a `QUEUE_DAY_CLOSED` audit row with the actor. Visitors get the live update only; no SMS, WhatsApp or push is sent.
  - While `closedOn` is the current queue day, joins and walk-ins get `409 QUEUE_CLOSED`. **The queue opens again by itself** once the location's queue day moves on (04:00 local): nothing has to be reset, an old `closedOn` just no longer applies.
  - Reopen clears `closedOn` (`QUEUE_DAY_REOPENED` audit row) and returns `{ location }`. Expired tickets stay expired. Staff can still bring back a no-show on a closed day (`PATCH /queue/:id/status`); only new tickets are refused.
  - `isQueueOpen` is still the provider's manual switch (`PATCH /locations/:id`, provider only) and is not changed by Close day or Reopen. A queue takes joins only when the switch is on **and** the day is not closed.
  - Every location response (`/locations`, `/locations/:id`, `/queue/locations`, `/queue/live`) carries `closedForToday` next to `isQueueOpen`; `closedOn` itself is not exposed. `GET /locations?openOnly=true` leaves out locations closed for today, before the page limit is applied (QM-86).
- **Insights (QM-69)**: `GET /insights` aggregates in SQL (`lib/insights/query.ts`), with no row limit, over entries whose `queueDate` is one of the last 7 or 30 queue days of their own location, today included. Wait time (join to call) and service time (call to done) are reported separately; the call time is read from the entry's `AuditLog` rows (`metadata.from` / `metadata.to`), so the status-change audit rows written by call-next and `PATCH /queue/:id/status` are part of the Insights contract (pinned by `insights/audit-contract.test.ts`) until a `calledAt` column replaces them. A no-show is called when next seen, so time away is wait, not visit time. The no-show rate is `NO_SHOW ÷ (COMPLETED + NO_SHOW)`. Insights does not close out earlier days itself; an entry still active on an earlier queue day is counted as expired. Every field is defined in `docs/01-product/KPIs-and-Analytics.md` §3. The SQL is tested against a real Postgres (`insights/route.db.test.ts`, run when `TEST_DATABASE_URL` is set; CI sets it and fails if it is missing).
- **Clinic list: search and paging (QM-86)**: `GET /locations` is public and returns one page of locations in name order.

  | Parameter | Meaning | Default | Bounds |
  | :--- | :--- | :--- | :--- |
  | `q` | Words to look for in the name or address. Every word must appear in one or the other, in any letter case | none | 80 characters after trimming, 8 different words, and no NUL character; anything beyond is refused with `400 VALIDATION_ERROR`, not cut short, so a result always answers the whole of `q` |
  | `limit` | Page size | 20 | 1 to 100. A value outside the range, or one that is not a number, is brought into range rather than refused |
  | `cursor` | `nextCursor` of the previous page, sent back unchanged with the same other parameters | first page | 1024 characters; text the API did not issue gets `400 VALIDATION_ERROR` |
  | `openOnly` | `true` keeps only locations whose switch is on and whose day is not closed | `false` | |
  | `mine` | `true` lists the signed-in account's organisation (`401` without a session, `403` without an organisation) | `false` | |
  | `organizationId` | Lists one organisation; ignored when `mine=true` | none | 64 characters |

  - **Rate limit**: 600 requests a minute per client IP address (`429 RATE_LIMITED`), counted before anything else. The route is public, so the limit is per address, not per account. One visitor's search box, which waits 350 ms after each keystroke, cannot send more than about 170 a minute, and a waiting room on one Wi-Fi address has every phone re-read its rows on each live update, so the limit sits well above both.
  - **Order of checks**: rate limit, then the session when `mine=true` (`401`/`403` whatever else the query holds), then the query string (`400`).
  - Response `200`: `{ locations: ServiceLocation[], hasMore: boolean, nextCursor: string | null }`. `nextCursor` is a string exactly when `hasMore` is true. Callers that send none of the new parameters get the first 20 as before, now by name instead of newest first, and can ignore the two new fields.
  - **Order**: `name` ascending, then `id`, in the database's collation. The cursor holds the last row's name and id, and the next page is the rows after that pair (keyset paging), so a row is never repeated or skipped while the list is unchanged, and a page stays correct when the cursor's own row has since been removed. The cursor is opaque to clients.
  - **Filter before limit**: search, `isQueueOpen` and closed-for-today are all conditions of the one page query. Closed-for-today depends on each location's time zone, so the API first reads the distinct time zones of locations whose `closedOn` could still apply (on or after the earliest queue day anywhere, UTC-12), works out each zone's queue day, and adds `closedOn IS NULL OR closedOn < that day` per zone. A page is therefore full whenever more rows exist.
  - **Search** uses Prisma `contains` with `mode: "insensitive"` (a parameterised `ILIKE`), with `%`, `_` and `\` in the visitor's text escaped so they match themselves. No SQL is built from strings. The schema, limits and response type are `LocationListQuerySchema` and `LocationListResponseSchema` in `@qm/shared`.
  - **Older API, newer app**: a body without `hasMore` comes from an API that predates search and ignores `q`. The app reads it as a last page and applies the same every-word, any-letter-case rule to the rows itself, so it never shows rows as matches that are not. Its refreshes then ask for that API's whole list again rather than a row count.
  - **Tests**: `apps/api/src/lib/locations/list.db.test.ts` runs the real query on Postgres (order under the database's collation at several page sizes, `%` `_` `\` matched literally, the open filter before the limit). It runs when `TEST_DATABASE_URL` names a migrated database, fails rather than skips when `CI` is set without it, and is skipped otherwise. Every `*.db.test.ts` reads the variable through `src/test/testDatabase.ts`, which refuses a database whose name does not contain "test", so fixture clinics can never reach a real list. `list.test.ts` covers the same rules on an in-memory stand-in, which every run includes.
  - **Scale note**: `ILIKE '%word%'` and the name order are not served by an index today. That is fine for hundreds of locations; a `pg_trgm` index on `name` and `address` and a `(name, id)` index are the next step if the list grows into the thousands.
- **Notification Trigger (`Should notify user?`)**: When a user's remaining position ahead drops to `<= notifyThreshold` and `notifiedAt IS NULL`, dispatch Push (if registered) and/or SMS/WhatsApp (if `smsConsent = true`), record in `NotificationLog`, and mark `NOTIFIED`. Alerts are sent after the HTTP response (`after()`, QM-70) with all channels in parallel, so join, walk-in, call-next, status and cancel never wait on a provider; a failure is reported to Sentry and never fails the request.
