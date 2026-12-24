# ADR-008: Verify the Account Phone with a One-Time Code Before Sending SMS (`QM-214`)

> **Status**: Accepted (design; security review approved 2026-12-18). QM-214's parts are implemented by its code PR (migration `20261219090000_add_phone_verification`); QM-215's by its own (migration `20261224090000_add_walk_in_phone_code`; "As built: the desk code" below). QM-218's are not.
> **Date**: 2026-12-18

---

## Context

Turn alerts go by SMS to `QueueEntry.phoneNumber`, a number nobody has proved they hold. Sign-up stores whatever phone was typed, `PATCH /auth/me` changes it with no check (`auth/me/route.ts`), and `POST /queue/join` even accepts `body.phoneNumber` (`queue/join/route.ts`), so one join can name any phone. Once Twilio credentials exist, anyone can make the service text a stranger, or pump paid SMS to numbers they profit from.

QM-72 is the go-live gate for Twilio. Its threat model (Jira comment of 2026-12-18) decided: alerts go only to the account's **current OTP-verified phone, read at send time**, through **Twilio Verify**; join ignores `body.phoneNumber`; +91 mobiles only; durable caps. The OTP caps are 3 an hour and 5 a day per account, 5 a day per phone, 50 a day per desk organization and 200 a day globally. QM-214 adds 10 checks an hour per account and a 60 s resend cooldown. It accepts six residual risks. Four apply to this design and are repeated below (QM-72's per-IP-limit risk is cited in decision 3; its desk-code risk belongs to QM-215).

Related work:

- **QM-213** (in progress in parallel): durable caps from a reserve-before-send ledger under `pg_advisory_xact_lock` in a fixed order, a keyed recipient hash (QM-104 pattern), an after-response sweep 48 hours later, the +91 destination check, the Restricted API Key, and `NOTIFICATION_SUPPRESSED` audit rows. This ADR reuses that machinery.
- **QM-212**: stores no SMS consent while SMS isn't configured, and `GET /auth/me` answers `alerts.sms`.
- **QM-215**: walk-in alerts only after a desk code. It reuses this design.
- **QM-75**: a phone change reaches active tickets; consent can be switched on the ticket.
- **QM-80**: phone-number sign-in. Out of scope, and see decision 9.

Questions this ADR answers: who generates and checks the code, how a code is bound to the right phone and account, what the API looks like to new and installed apps, where alerts read the phone, how the caps hold across restarts and accounts, and what personal data this keeps and for how long.

## Decision

### 1. Twilio Verify sends and checks the codes; binding, caps and the +91 check stay ours

`POST /auth/phone/verify/start` asks Verify to send an SMS code to the phone. `POST /auth/phone/verify/check` asks Verify whether the code is right. The Verify service (decision 6) is set to 6 digits; codes live 10 minutes; Verify allows 5 checks per verification and refuses the rest.

Verify, not our own codes, because:

- **No code storage.** We never hold a code or its hash, so there is nothing to brute-force or leak from the database, and no constant-time comparison or expiry logic of ours to get wrong.
- **Attempt limits are enforced by Twilio** per verification, under ours (decision 5).
- **Fraud Guard** (Verify's SMS pumping protection) and Verify's Geo Permissions block the toll-fraud patterns per destination before a message is billed.
- **Delivery in India.** OTP traffic in India must go over DLT-registered templates and senders. Verify is Twilio's managed OTP route; with our own codes we would register and maintain our own OTP template and sender (QM-129 already does this for alerts) and own deliverability. The owner confirms with Twilio that the Verify service delivers to Indian numbers without our own DLT OTP template (open question 1).
- **Cost** is bounded by our caps: at most 200 starts a day (decision 5).

What stays ours, because Verify can't do it:

- **Binding.** Verify knows a phone and a code, not our accounts. Which account a verified phone belongs to, and whether that verification is still current, is decided by our pending row (decision 2).
- **Durable caps** per account, per phone across accounts, per organization and globally (decision 5). Verify's own rate limits are per service and per phone, and don't know our accounts.
- **The +91 check**, in code, as well as in Twilio's Geo Permissions (QM-72: both).
- **Enumeration-neutral answers** (decision 3) and the audit trail.

### 2. Data model (all additive; expand and contract)

**`User.phoneVerifiedAt DateTime?`**: when the account's current `phone` was last proved by a code. Null means unverified. Set only by a successful check, in the same transaction that writes `User.phone` from the pending row. Cleared in the same transaction as any change to `User.phone` by `PATCH /auth/me`. A save of the same normalized phone keeps it.

**The database enforces the clearing** (security review), so no writer of `User.phone` can forget it: the trigger `User_clear_phone_verification` (`BEFORE UPDATE OF phone`) sets `NEW.phoneVerifiedAt = NULL` when `NEW.phone IS DISTINCT FROM OLD.phone` and the same update didn't change `phoneVerifiedAt`. A successful check sets both, so it keeps its time. Seeds, scripts, QM-75 and any future writer are covered. A second trigger, `User_no_verified_insert` (`BEFORE INSERT`), sets `NEW.phoneVerifiedAt = NULL`, so no insert (sign-up confirmation, seeds, scripts) can create an account that starts verified. Like ADR-006's trigger, both live in the migration. The database tests run on a database prepared by `prisma migrate deploy` (CI: `npm run db:deploy --workspace=@qm/api`), never `db push`, so the triggers exist there. Database tests: a raw `user.update({ phone })` loses verification, and a `user.create` with `phoneVerifiedAt` set stores null. Existing accounts start null: nobody is verified until they verify. That is the intent, since sign-up phones were never checked.

**`PhoneVerification`**, one row per start: the pending verification and the OTP send ledger in one table. Columns:

| Column | Type | Meaning |
| :--- | :--- | :--- |
| `id` | `String @id @default(cuid())` | |
| `purpose` | enum `PhoneVerificationPurpose { ACCOUNT, WALK_IN }` | `WALK_IN` is for QM-215. It ships in this migration and nothing writes it until QM-215, as `EXPIRED` did (System-Architecture.md, expand/contract for enum values). |
| `userId` | `String?`, FK `User`, **`onDelete: SetNull`** | The account being verified (`ACCOUNT`). SetNull, not Cascade: deleting the account must not delete the rows the per-phone and global caps count (QM-213's "delete the account and rejoin: still refused"). |
| `phone` | `String?` | E.164, `+91[6-9]\d{9}`. Needed to write `User.phone` on success. **Never stored on a `SUPPRESSED` row** (only `phoneHash` is needed to count), and nulled in the same write that sets `FAILED`. Otherwise nulled as soon as the row closes: consumed, superseded, expired (by the sweep), or its account deleted. |
| `phoneHash` | `String` | QM-213's keyed recipient hash of the E.164 number: the **same function and label** as `NotificationLog.recipientHash`, so one phone hashes the same in both tables. Counts per phone across accounts. |
| `sendStatus` | enum `PhoneVerificationSendStatus { RESERVED, SENT, FAILED, SUPPRESSED }` | `RESERVED` is written before Verify is called; `SENT` or `FAILED` after. `SUPPRESSED` means a phone or global cap refused the send and nothing went out (decision 3). |
| `errorCode` | `String?` | A fixed code for `FAILED` (`NotificationErrorCodeSchema` values) or `SUPPRESSED` (`PHONE_CAP`, `GLOBAL_CAP`). Never provider text and never the phone. |
| `verificationSid` | `String?` | Verify's id for this verification (`VE...`). The check is a VerificationCheck by this id **with the submitted code**; success never comes from fetching a verification's status. Verify may reuse one pending verification (same id, same code, one attempt counter) for every start to the same number within its 10 minutes, whichever account asked (open question 1). So rows of different accounts can share an id: a superseded row never cancels its Verify verification, and binding to the account comes from our row, not from the id. Nulled when the row closes, like `providerMessageId` at account deletion (Twilio can look it up and shows the phone). |
| `checkCount` | `Int @default(0)` | Every check made against this row, **whatever its status** (`RESERVED`, `SENT`, `FAILED` or `SUPPRESSED`), counted before Verify is called. At 5 the row answers `PHONE_CODE_EXPIRED`. One counter for every status, so the answers to a run of checks never depend on whether the start was suppressed (security review). |
| `expiresAt` | `DateTime` | `createdAt` plus 10 minutes, Verify's lifetime. |
| `consumedAt` | `DateTime?` | When a check succeeded with it. |
| `supersededAt` | `DateTime?` | When a newer start or a phone change closed it. |
| `createdAt` | `DateTime @default(now())` | |

Indexes: `(userId, createdAt)` for the newest row, the account caps and the check count; `(phoneHash, createdAt)` for the per-phone cap; `(createdAt)` for the global cap and the sweep. QM-215 adds its own columns (`queueEntryId`, `organizationId`, each `onDelete: SetNull`) and indexes in its own additive migration.

**The 48-hour sweep.** It runs after the response, at most once every 10 minutes per API process, and is triggered from start, check and QM-213's dispatch path. It is QM-213's sweep, extended rather than duplicated. It does two things:

- nulls `phone` and `verificationSid` on every row whose `expiresAt` has passed;
- deletes rows older than 48 hours, which outlives every cap window (24 hours at most).

**"Newest pending row" binding.** `check` takes only the code. The phone comes from the server's row, never from the request.

- **Start.** Under the `User` row lock (decision 5), start inserts the new row and sets `supersededAt` on every other open `ACCOUNT` row of the account in the same transaction. So at most one row per account is open.
- **Check.** It uses the account's newest `ACCOUNT` row (`ORDER BY createdAt DESC, id DESC LIMIT 1`). It succeeds only if that row is open, meaning not consumed, not superseded and not expired, and `SENT`.
- **Success.** In one transaction: lock the `User` row `FOR UPDATE`, re-read the newest row, and only if it is **still the same row and still open**:
  - set `User.phone = row.phone` and `User.phoneVerifiedAt = now()`;
  - set the row's `consumedAt` and null its `phone` and `verificationSid`;
  - write the audit row `PHONE_VERIFIED`, with no phone.
- **A newer start or a phone change** made while Verify was answering has closed the row, so the check answers `PHONE_CODE_EXPIRED` and changes nothing.
- **The ticket's test**: start for A, `PATCH` to B, check A's code. The `PATCH` superseded A's row, so B stays unverified and A is not written.

**`QueueEntry.phoneVerifiedAt DateTime?`** (QM-215, its migration): set on one walk-in ticket when the visitor reads back the desk code. Nothing is stored beyond the ticket. Online tickets never use it: their destination is the account's (decision 4).

**Migrations** are expand-only. The first creates the two enums, the table, its indexes and `User.phoneVerifiedAt`, all nullable or defaulted, so the API version before it keeps working between `migrate deploy` and the new API going live. That version neither reads nor writes them. QM-215 adds `QueueEntry.phoneVerifiedAt` and its `PhoneVerification` columns. The contract step, removing `phoneNumber` from `JoinQueueRequestSchema`, waits until no supported app sends it (decision 3).

### 3. API contracts

Both new routes are declared with `defineRoute` (`lib/route/pipeline.ts`): `roles: ["USER"]` (visitors; staff and owners don't get alerts on their own accounts). Each also has an in-memory per-IP limit as an early filter only (QM-72's accepted risk on in-memory per-IP limits). The durable caps are in the handler, because they depend on the outcome (decision 5).

**`POST /api/v1/auth/phone/verify/start`**

- **Request:** `PhoneVerifyStartRequestSchema = { phone: IndianMobileSchema }`. `IndianMobileSchema` is `PhoneSchema` refined to `^\+91[6-9]\d{9}$`. Any other number answers the pipeline's usual `400 VALIDATION_ERROR` ("Enter an Indian mobile number"). That reveals nothing about anyone else.
- **`202 { status: "CODE_SENT_IF_ALLOWED" }`**, the same body and the same timing whether a code was sent or suppressed. It covers:
  - a send;
  - the per-phone cap (5 a day across accounts);
  - the global cap (200 a day);
  - any Verify refusal, such as a landline or an invalid number.

  So nobody can learn whether another account is verifying a phone or has used up its budget. Same timing: the Verify call runs after the response (`after()`, like the alerts), so a suppressed start doesn't answer faster than a sent one. A failure after the response is recorded on the row as `FAILED` with a fixed code, and reported to Sentry as structured facts only (QM-151 pattern).

  **The after-response step is conditional** (security review). A `PATCH` or an account deletion can close the row between the commit and the Verify call. So the step first re-reads the row and calls Verify only if it is still `RESERVED`, not superseded, not consumed and still has its `userId`. It then writes the outcome with `updateMany WHERE id = ? AND sendStatus = 'RESERVED' AND supersededAt IS NULL AND consumedAt IS NULL AND userId IS NOT NULL`. If that matches no row (the row closed while Verify was answering), no `verificationSid` is stored. Database tests: `PATCH`, and `deleteAccountData`, between the start's commit and the Verify call each leave no id stored and, in the first case, make no Verify call.
- **`429 RATE_LIMITED`**, the pipeline's existing code and envelope, for the caller's **own** limits only:
  - the 60 s resend cooldown;
  - 3 starts an hour and 5 a day per account.

  The body is identical for every phone: `details: { retryAfterSeconds }`, computed from the account's own rows, never from the phone's.
- **`503 PHONE_VERIFICATION_UNAVAILABLE`** while Verify isn't configured (decision 6). It says nothing about the phone.

**`POST /api/v1/auth/phone/verify/check`**

- **Request:** `PhoneVerifyCheckRequestSchema = { code: /^\d{6}$/ }`. Only the code.
- **`200 ProfileResponseSchema`**, the profile with the newly verified `phone`.
- **`400 PHONE_CODE_INCORRECT`**: Verify answered "pending", that is, a wrong code. A row still `RESERVED`, `FAILED` or `SUPPRESSED` also answers this, without calling Verify. So a suppressed start looks exactly like a sent one whose code was mistyped. Every check counts toward the row's 5 and the account's 10 an hour, whatever the row's status, `RESERVED` included. A legitimate user can't know the code before it is sent, so this costs them nothing. A split counter would make the 6th answer differ between a `RESERVED` row (the code still on its way) and a `SUPPRESSED` one, an oracle for the phone and global caps. It also bounds a row stuck in `RESERVED`, for example when a spin-down kills the after-response step. Test: the same sequence of checks gets the same answers against a row that is `RESERVED` then `SENT`, `SUPPRESSED`, or `FAILED`, with `PHONE_CODE_EXPIRED` on the 6th each time.
- **Verify's "not found" or "max attempts" maps to `PHONE_CODE_INCORRECT`** while the row's own `checkCount` is below 5 (security re-review). Verify may share one pending verification per number across accounts (decision 2); another account's checks could spend its attempts, and answering `EXPIRED` early would tell this caller that the number is being verified elsewhere. The row then reaches its own 5 and answers `PHONE_CODE_EXPIRED` like any other.
- **Same timing** (security review): every `400` and `200` answer of check is held to a minimum of **1.5 s** from the request (`PHONE_CHECK_MIN_RESPONSE_MS`), above a typical Verify round trip. Otherwise a wrong code against a suppressed row would answer faster than one Verify had to check, telling a caller that the number's or the service's budget was spent. The wait happens **after the commit**, never while holding the `User` row lock or an `otp:*` advisory lock, so the floor can't serialize other requests. A unit test shows that both paths clear the floor and that no lock is held during the wait. Verify answers slower than the floor still differ; that is residual risk 8.
- **`400 PHONE_CODE_EXPIRED`**: there is no open newest row (none, expired, superseded or consumed); the row's 5 checks are used, so the 6th fails here; or the success transaction found the row no longer newest and open.
- **`429 RATE_LIMITED`**: 10 checks an hour per account (decision 5).
- **`503 PHONE_VERIFICATION_UNAVAILABLE`**: Verify isn't configured, or answered 5xx or timed out. The check still counts.

**`PATCH /api/v1/auth/me`** keeps its request, `{ phone }`, and its answer. When the normalized phone differs from the stored one, the same transaction sets `phoneVerifiedAt = null` and closes the account's open `PhoneVerification` rows (`supersededAt`, `phone` and `verificationSid` nulled). Its audit row `PROFILE_PHONE_UPDATED` gains `metadata: { verificationCleared: true }`, still with no phone. Installed apps keep changing the phone this way; the phone just isn't verified. The new app changes the phone only through start and check (decision 10).

**`POST /api/v1/queue/join`**:

- It ignores `body.phoneNumber`. The schema keeps accepting the field so older clients still parse, and marks it deprecated. The ticket's `phoneNumber` is the account's normalized phone, kept as the joined-with value that staff see.
- With `smsConsent: true` and an account phone that isn't verified, it answers **`400 PHONE_NOT_VERIFIED`** ("Verify your phone on the Profile tab to get text alerts, or join without them.") before anything is written.
- QM-212 already stores no consent while SMS isn't configured. While that holds, this refusal can't fire. So nobody sees it before go-live.
- `PHONE_REQUIRED` and `PHONE_INVALID` keep their meaning.

**New error codes**: `PHONE_CODE_INCORRECT`, `PHONE_CODE_EXPIRED`, `PHONE_VERIFICATION_UNAVAILABLE` (in `PhoneVerifyErrorCodeSchema`) and `PHONE_NOT_VERIFIED` (added to `JoinQueueErrorCodeSchema`).

**Installed apps that don't know the new codes.** System-Architecture.md's enum rule is about **response bodies** the app parses: a new enum value there breaks installed apps. Error codes are not parsed against an enum:

- `ApiErrorSchema.code` is `z.string()`;
- the app compares a refusal's code only to the values it knows (`joinFailure` in `apps/mobile/src/queue/joinRequest.ts`);
- for any other code it shows the server's `message` (`refusalMessage`).

So an installed app that joins with alerts on and an unverified phone shows the `PHONE_NOT_VERIFIED` message in the join screen's error box. It has no verify flow, so the visitor joins with alerts off, or updates the app. No old app calls the verify routes. That is why each new code comes with a complete, actionable `message`. Before go-live, `MIN_APP_VERSION` is raised to the first app version with the verify flow (owner decision 2026-12-18; decision 8), so phone apps that can't verify are asked to update instead. The web app is always current.

**DTOs, all additive:**

- `ProfileDtoSchema` gains `phoneVerified: z.boolean().optional()`. It is optional so the new app still reads an older API. Installed apps ignore it.
- QM-212's `AlertsAvailabilitySchema` gains `phoneVerification: z.boolean().optional()`, true when Verify is configured. The app offers the verify flow only then, and otherwise saves the phone with `PATCH` as today.
- No queue-entry DTO changes. Walk-in DTO fields are QM-215's to decide.

**Shared Zod (`packages/shared`)**, a new `phoneVerification.ts` exported from the index:

- `IndianMobileSchema`, `PhoneVerifyStartRequestSchema`, `PhoneVerifyStartResponseSchema` (`{ status: z.literal("CODE_SENT_IF_ALLOWED") }`), `PhoneVerifyCheckRequestSchema`, `PhoneVerifyErrorCodeSchema`;
- the constants `PHONE_CODE_LENGTH = 6`, `PHONE_CODE_TTL_SECONDS = 600` and `PHONE_RESEND_COOLDOWN_SECONDS = 60`, which the app uses for its countdown;
- `PHONE_NOT_VERIFIED` in `JoinQueueErrorCodeSchema`, and the two DTO fields above.

The start response and the check's `ProfileResponseSchema` go into the screen tests' `RESPONSE_SCHEMAS`.

### 4. Alerts read the account's current verified phone at send time

For an **online ticket** (`entryType ONLINE` with a `userId`), both dispatchers (`dispatchTurnApproachingNotifications`, `dispatchCalledNotification` in `lib/notifications/dispatcher.ts`) read the account's `phone`, `phoneVerifiedAt` and `deletedAt` with the entry. SMS goes to `User.phone` only if all of these hold:

- the ticket has `smsConsent`;
- the account exists and isn't deleted;
- `phoneVerifiedAt` is set;
- the phone passes the +91 check.

`QueueEntry.phoneNumber` is no longer an SMS destination for online tickets. Otherwise nothing goes by SMS, and QM-213's `NOTIFICATION_SUPPRESSED` audit row records `{channel, kind, reason: "PHONE_NOT_VERIFIED"}` (no phone, no new response enum value). Push is unaffected.

QM-213's per-phone cap and recipient hash are computed on this destination. The rule covers **every phone channel**, SMS and WhatsApp alike, so enabling WhatsApp later can't skip it.

**Walk-ins fail closed in QM-214's dispatcher change** (security review): a phone channel goes out only for (`ONLINE` and the account's phone verified) or (`WALK_IN` and the ticket's `phoneVerifiedAt` set). The ticket column arrives with QM-215, so until then no walk-in gets SMS or WhatsApp, whatever QM-213 does; a test covers a walk-in with consent. QM-215 then texts `QueueEntry.phoneNumber` once that ticket's code is confirmed.

Impact:

- **QM-75**: its first criterion, alerts follow a phone change to Waiting and Turn-is-near tickets, is met for SMS by this read. A verified change reaches every active ticket's next alert, and an unverified change (`PATCH`) stops SMS on them until the new phone is verified. **Owner decision (2026-12-18): a verified phone change applies to active tickets automatically**, which closes QM-75's open question. QM-75 still owns the per-ticket consent switch, its audit and RBAC. It also owns whether `QueueEntry.phoneNumber`, which staff see, follows the change. Its "valid profile phone" check becomes "verified profile phone" (QM-223: `409 PHONE_NOT_VERIFIED`).
- **Account deletion**: `deleteAccountData` deletes the `User` row, tickets keep `userId = null` with `smsConsent = false`, and there is no account phone left to read, so nothing is sent. Before the delete, it nulls `phone` and `verificationSid` on the account's `PhoneVerification` rows, and the FK sets their `userId` to null. Their `phoneHash` stays until the 48-hour sweep, so the per-phone cap survives "delete and sign up again" (QM-72 accepted risk 2).
- **Shared family phones**: a verified phone is **not unique**. Several accounts may verify the same number, and each account's tickets alert it. No answer ever reveals that another account holds a phone. The per-phone caps (5 OTP starts and QM-213's 6 alerts a day) are shared by every account and walk-in that use the number. A family with many tickets on one phone in a day can reach the alert cap, after which push still works.

### 5. Caps reuse QM-213's machinery, in their own ledger

What is the same as QM-213:

- the advisory-lock helper and its fixed order: global, organization, account, recipient;
- the keyed recipient hash;
- the counting predicate: `RESERVED`, `SENT`, and `FAILED` with a provider-reached code count, and `SUPPRESSED` does not;
- the env parsing of cap defaults;
- the Sentry report when a global budget is spent: once per process per day, fails closed;
- the after-response sweep.

What is different: the ledger is **`PhoneVerification`, not `NotificationLog`**. `NotificationLog.queueEntryId` is required and alert caps count per ticket and organization; OTP sends belong to an account, or to a desk (QM-215), and have their own budgets. The lock keys use their own namespace (`otp:global`, `otp:org:<id>`, `otp:account:<id>`, `otp:phone:<hash>`). So no OTP start waits on an alert send, and the two budgets never mix. A transaction takes OTP keys or alert keys, never both.

**Lock order in start, check and `PATCH`:** the `User` row `FOR UPDATE` first, which is the "account first" rule of `lib/queue/locks.ts`, then the advisory keys in QM-213's order.

**Start**, in one transaction, then commit, then call Verify after the response:

1. Lock the user, then `otp:global`, `otp:account`, `otp:phone`.
2. Account limits, answered `429` and counting every row including `SUPPRESSED`:
   - the newest row is younger than 60 s;
   - 3 rows in the last hour;
   - 5 rows in the last 24 hours.
3. Phone and global limits, counted by the predicate, which answer `202` with a `SUPPRESSED` row:
   - 5 per `phoneHash` in 24 hours, across accounts;
   - 200 globally in 24 hours.
4. Otherwise insert `RESERVED` and supersede older rows.

**Check:**

1. Under the user lock and `otp:account`, refuse with `429` once `checkCount` summed over the account's rows created in the last 70 minutes reaches 10. A check can only target a row younger than 10 minutes, so every check of the last hour is counted. Checks made up to 10 minutes before the hour can count too, which is slightly stricter than "10 an hour" and needs no extra table.
2. Increment the row's `checkCount`, whatever its status, and commit. Database test: a row left `RESERVED` refuses the 11th check in the hour with `429`.
3. Only then call Verify.

**Values (env, documented defaults, in the same parser as QM-213's caps):**

| Variable | Default |
| :--- | :--- |
| `OTP_CAP_ACCOUNT_HOUR` | 3 |
| `OTP_CAP_ACCOUNT_DAY` | 5 |
| `OTP_CAP_PHONE_DAY` | 5 |
| `OTP_CAP_GLOBAL_DAY` | 200 |
| `OTP_CAP_CHECKS_HOUR` | 10 |
| `OTP_CAP_DESK_ORGANIZATION_DAY` | 50 (QM-215) |

The 60 s cooldown, the 10-minute lifetime and the 5 checks per verification are constants: they match the Verify service's settings. The names follow QM-213's pattern (`TEXT_ALERT_CAP_<SCOPE>_<WINDOW>`), renamed by QM-214's code PR from this ADR's first draft.

A cap survives a restart because it is counted from committed rows, not memory (the ticket's test).

### 6. Environment and secrets

- **`TWILIO_VERIFY_SERVICE_SID`** (`VA...`): the Verify service. It goes in `render.yaml` with `sync: false` and in the blueprint test, like QM-213's keys, and in `.env.example` and `docker-compose.prod.yml`.
- **Credentials:** QM-213's Restricted API Key (`TWILIO_API_KEY_SID`, `TWILIO_API_KEY_SECRET`) with `TWILIO_ACCOUNT_SID`, never the main Auth Token. The key needs Verify permissions as well as Messaging.
- **`isPhoneVerificationConfigured()`** is true when the Verify service id and those credentials are set. It drives `alerts.phoneVerification` and the `503`.
- **Owner actions before go-live**, added to QM-72's list:
  - create the Verify service: 6 digits, 10 minutes, Fraud Guard on, India only in Verify Geo Permissions;
  - grant the Restricted API Key Verify permissions, or fall back as open question 1 says;
  - set `PHONE_VERIFY_FAKE=1` and `PHONE_VERIFY_FAKE_CODE` on the dev API only;
  - set `TWILIO_VERIFY_SERVICE_SID` on the production API in Render (Save only, then deploy).
- **Dev and tests** (owner decision 2026-12-18: a fake Verify provider on dev only). Unit and database tests inject a fake like `NotificationProviders`. The deployed dev API uses the fake through a gate that can't open by accident. `NODE_ENV` can't be the gate: every deployed image, dev included, runs with `NODE_ENV=production` (`apps/api/Dockerfile`, `render.dev.yaml`, the compose files). Nor may the fake ever be chosen because Verify is unconfigured, as `providers.ts` does for alerts outside production: a deployment that merely lacks `NODE_ENV=production` would then accept a known code for any phone.
  - (a) **Positive opt-in only**: the fake is selected only when `PHONE_VERIFY_FAKE=1` **and** the variable `SENTRY_ENVIRONMENT` itself equals `development` exactly (dev's value in `render.dev.yaml`). Not the environment Sentry computes (`sentry.ts` falls back to `NODE_ENV`), so `next dev` plus the opt-in doesn't open it. Otherwise an unconfigured Verify always answers `503 PHONE_VERIFICATION_UNAVAILABLE`.
  - Answers, as built: start and check answer `503 PHONE_VERIFICATION_UNAVAILABLE` in every refused case, the dashboard declares `PHONE_VERIFY_FAKE` and `PHONE_VERIFY_FAKE_CODE` on dev with `sync: false` (`render.dev.yaml`), and the opt-in beside Twilio is reported to Sentry once per API process (`selectPhoneVerifyProvider` in `lib/notifications/verifyProvider.ts`).
  - (b) **Refuses next to real credentials**: with the opt-in set, start and check answer `503` and report to Sentry if **any** variable whose name starts with `TWILIO_` is set, meaning present and non-empty (today `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_API_KEY_*`, `TWILIO_SMS_FROM`, `TWILIO_WHATSAPP_*`, `TWILIO_VERIFY_SERVICE_SID`), so a future Twilio variable can't be missed. Dev declares none (`render.dev.yaml`, QM-146).
  - (c) `renderBlueprints.test.ts` asserts that `render.yaml` (production) declares neither `PHONE_VERIFY_FAKE` nor `PHONE_VERIFY_FAKE_CODE`, nor a `SENTRY_ENVIRONMENT` of `development`. `TWILIO_VERIFY_SERVICE_SID` joins `PRODUCTION_ONLY_API_KEYS` there, so the parity test doesn't ask for it on dev.
  - (d) A unit test covers each combination: opt-in with and without `SENTRY_ENVIRONMENT=development`, with each Twilio variable set, and unset, plus a `TWILIO_` variable set to an empty string (the fake still opens) and a made-up `TWILIO_FUTURE_X` (the fake refuses).
  - (e) **The fake code comes from env**, `PHONE_VERIFY_FAKE_CODE` (6 digits, `sync: false` on dev), and the fake refuses (`503`) without it. A literal would be public in this repository; dev holds test accounts only, but a secret code keeps strangers on dev from verifying arbitrary numbers in our records. The fake sends nothing and logs no phone.

### 7. Privacy (DPDP)

**What is stored:**

- `User.phoneVerifiedAt`, a time, kept for the life of the account;
- per start, a `PhoneVerification` row:
  - the E.164 `phone` and Verify's `verificationSid` until the row closes: at most 10 minutes plus one sweep interval, or at once on success, supersede, `PATCH`, account deletion or a `FAILED` send. A `SUPPRESSED` row never holds the phone;
  - the keyed `phoneHash`, `sendStatus`, `errorCode`, `checkCount` and timestamps, until the 48-hour sweep;
- the audit row `PHONE_VERIFIED`, and `PROFILE_PHONE_UPDATED` with `verificationCleared`, both without the phone.

No code is ever stored, by us or in logs. Logs and Sentry carry row ids and fixed codes only, never a phone.

**Twilio (processor)** receives the phone and sends the code. It keeps its Verify logs under its own retention. The privacy notice names Twilio for verification codes as it does for alerts.

**Purpose limitation:** the verification is used only to decide where SMS alerts go. It is not an identity check and not a sign-in factor (decision 9).

**Deletion:** `deleteAccountData` nulls the account's rows' `phone` and `verificationSid`. The FK sets `userId` null. The sweep deletes the rows within 48 hours.

**Docs updated by QM-214's code PR:** the privacy notice (`apps/mobile/src/legal/privacyPolicy.ts`, "We send a one-time code by SMS through Twilio to confirm your phone before we text you; we keep only that you confirmed it and when") and the DPDP data inventory (Database-Schema.md section 1).

### 8. Rollout order

1. **QM-213** merges first. This ADR's caps reuse its lock helper, recipient hash, counting predicate, sweep and Restricted API Key. QM-212 is merged or merging, since it provides `alerts`.
2. **QM-214 API**: the migration, the routes, the `PATCH` change, the join change, the dispatcher's send-time lookup (walk-ins get no phone alerts from here until QM-215) and the `User_clear_phone_verification` trigger, in one PR. Harmless before go-live: SMS isn't configured, so QM-212 keeps consent off and `PHONE_NOT_VERIFIED` can't fire, and start answers `503` until Verify is configured.
3. **QM-214 app**: the Profile verify flow. It can be the same PR. It ships as a store build because it adds a screen, and the next `MIN_APP_VERSION` is that build's version.
4. **QM-75**: the per-ticket consent switch, which builds on decision 4.
5. **QM-215**: the desk code, its migration, and walk-in SMS turned on.
6. **Go-live (QM-72)**:
   - QM-129, QM-212, QM-213, QM-214, QM-215 and QM-75 are Done, and the owner's Twilio and DLT actions are complete;
   - raise `MIN_APP_VERSION` to the verify-capable app version (owner decision 2026-12-18);
   - then set the Twilio credentials and `TWILIO_VERIFY_SERVICE_SID`, no earlier than the queue day after QM-212 is in production;
   - then visitors verify and turn alerts on.

   Nobody is verified on day one, so SMS starts as people verify.

### 9. Not a login factor

Verification proves that the holder of the account read a code sent to the phone, at that time, and nothing more:

- it is never used to sign in, to reset a password, to recover an account or to confirm an email;
- `phoneVerifiedAt` is read only by the alert dispatchers, the join's consent check and the profile DTO;
- a verified phone is not unique and identifies no account.

QM-80, phone sign-in, would need its own design and ADR, and may not reuse this table or flag as an authenticator. A guard test (an allowlist over all of `apps/api/src/**`, security review) fails if any module other than these mentions `phoneVerifiedAt`, `phoneVerification` or `PhoneVerification` as text (so `select`, `where` and `$queryRaw` uses are all caught): the alert dispatchers, the join route, `auth/me`, `auth/phone/verify/*`, `deleteAccountData`, the sweep and the caps helper. The allowlist names files, never directories: if `toProfile` moves under `lib/auth/**`, that one file is added. As built (`src/test/phoneVerificationNotLoginFactor.test.ts`): `auth/me/route.ts`, `lib/auth/profile.ts` (where `toProfile` moved, shared with check), the two verify routes, `queue/join/route.ts`, `lib/account/deleteAccount.ts`, `lib/notifications/dispatcher.ts`, `lib/notifications/phoneVerifyCaps.ts` (the caps helper and the sweep) and `lib/notifications/verifyProvider.ts` (the Verify client and `isPhoneVerificationConfigured`). QM-215 adds the two desk-code routes, `lib/notifications/walkInPhoneCode.ts`, `lib/notifications/walkInAlerts.ts` and `queue/live/route.ts`, which use the ticket's confirmation and no account's. Test files are not scanned. Sign-in, reset and recovery code in `lib/auth/**` is therefore covered.

### 10. App

Profile's phone change, when `alerts.phoneVerification` is true, runs the flow:

1. Enter the number; start answers 202.
2. A 6-digit code field with a resend button counting down 60 s, and the wording "If a code doesn't arrive in a minute, check the number and try again."
3. Check; on 200, the profile shows the phone as verified.

The UX states (default, loading, error, rate limited) are specified in QM-214's code PR by `sdlc-ux-designer`. Joining with alerts on and an unverified phone shows the `PHONE_NOT_VERIFIED` message with a link to Profile.

### As built: the desk code (QM-215)

QM-215 reuses the design with the ticket in the account's place. The contract is in System-Architecture.md, "Walk-in alerts only after a desk code". What this ADR left to it:

- **Limits that answer 429** are the desk's own: 3 starts per ticket ever, the 60 s cooldown per ticket, and `OTP_CAP_DESK_ORGANIZATION_DAY`. They count every row, whatever became of it, so they reveal no shared cap.
- **No hourly check cap**: 3 starts of 5 checks bound a ticket to 15 checks.
- **Only waiting tickets of the current queue day** can have a code: a called ticket gets no further alert.
- **Only approved clinics** can send one (`CLINIC_NOT_APPROVED`), which this ADR didn't state. A clinic under review sends no alerts (QM-81), and without this rule anyone who signs up as an owner could text codes to strangers before review.
- **A missed "turn is near" text** goes out on confirmation, when the ticket was already `NOTIFIED` before its phone was confirmed.
- **Withdrawing consent** (QM-227; a QM-72 condition from QM-215's security review): a walk-in has no switch of its own (QM-75's is for accounts), so staff at the ticket's location turn its alerts off when asked, `POST /queue/:id/alerts/off`. It is off only, and clears the ticket's consent and `phoneVerifiedAt` and closes its open code in one transaction. The two races are settled by locks, not timing: a check's second transaction locks the ticket and finds no consent, so it confirms nothing; and a text's reservation re-reads consent under a share lock on the ticket, taken after the `text-alert:` locks, which no transaction that changes a ticket waits for. **Accepted:** a text already reserved, or a code already handed to Verify, when alerts are turned off can still arrive (as residual risk 10); the privacy policy says so.
- **DTO**: `phoneConfirmed` on `GET /queue/live` for walk-ins that agreed to alerts; `alerts.walkIn` on `GET /auth/me`.
- **Shared numbers**: Verify may reuse one pending verification per number (open question 1), so a code used for one ticket can leave another ticket's, or an account's, code for that number unusable. The desk sends a new one. For the same reason a staff member could start an account verification for the visitor's number from a visitor account of their own and enter the read-out code there: that account would then text the visitor, within the per-phone alert cap, and gains no sign-in. Accepted (security review).

## Alternatives considered

- **Our own codes** (generate, store a hash, send by our Messaging Service, check ourselves). Rejected for decision 1's reasons: we would own code storage, brute-force limits and expiry, and India OTP DLT registration and deliverability, and we would lose Fraud Guard. Kept as the fallback if Verify can't deliver in India for us (open question 1).
- **Verify by phone only** (`check` takes `{phone, code}` and Verify checks by `To`). Rejected: the client would name the phone at check time, which reopens "start for A, switch to B" races and lets a check verify a phone the account never started. Binding to our row and checking by `VerificationSid` closes both.
- **Store the verified phone on the ticket at join** (verify, then copy it to `QueueEntry.phoneNumber`). Rejected: a later phone change wouldn't reach active tickets (QM-75), and a phone the account dropped would keep being texted. Reading the account at send time does both, with one lookup.
- **Record OTP sends in `NotificationLog`**. Rejected: its `queueEntryId` is required, its caps are per ticket and organization, and mixing OTP and alert budgets would let OTP abuse spend alert budget.
- **A separate check-attempt table**, or counting checks from `AuditLog`. Rejected for now: `checkCount` per row with a 70-minute window gives a slightly stricter cap with no extra table and no new `AuditLog` index.
- **429 for the phone and global caps.** Rejected: it would tell a caller that some other account is verifying that phone, or that the service is near its budget. Only the caller's own limits answer 429.
- **Verify within the request** (await Verify, then answer). Rejected: a suppressed start would answer measurably faster than a real send, which is a timing oracle for the per-phone cap.
- **Unique verified phones** (one account per verified number). Rejected: it breaks shared family phones and turns start into an "is this number registered?" oracle.

## Accepted residual risks

QM-214's code PR restates each of these in its description and in a code comment where the risk lives (the start and check routes, the sweep, the caps helper), as ADR-007 does.

From QM-72, applied here:

1. **Someone typing a victim's number can use up that phone's daily OTP budget** (5 a day). That delays the victim turning on alerts by up to 24 hours; push is unaffected. The silent `202` keeps it from becoming an oracle. The holder of the number can also receive up to 5 unwanted code SMS a day from strangers' starts, and, since Verify may share one pending verification per number (decision 2), a stranger's wrong codes can use up the holder's 5 attempts on it; both are bounded by the per-phone cap. The Verify message says "If you didn't ask for this code, ignore this message. Never share it.", which also covers someone asking the holder to read out a code they started.
2. **`phoneHash` rows outlive account deletion by up to 48 hours**, for fraud prevention: the per-phone cap.
3. **Rotating `JWT_SECRET` resets the per-phone OTP caps for a day**, because the hash key derives from it. The account and global caps don't depend on it.
4. **Recycled numbers keep their verification** until a 180-day re-verification ships. The new holder of a recycled number could get the old account's turn alerts. They carry no names (QM-129).

New in this ADR:

5. **A start that Verify refuses after the response** (an invalid or unreachable number) looks like a sent one. The visitor waits for a code that doesn't come and tries again after the cooldown. The app's wording says so.
6. **Sweeps run only while the API gets traffic**, as QM-104's and QM-213's do. With no requests, a closed row's phone can stay past its 10 minutes until the next request. The data is already bounded by the account caps and is swept at the next request.
7. **The hourly check cap counts by row age**, so it can refuse slightly earlier than "10 in the last 60 minutes" (decision 5).
8. **A Verify answer slower than the check's 1.5 s floor** still answers later than a suppressed row's check would. Over many tries this can hint that a number's budget was spent. Bounded by 10 checks an hour per account; raise the floor if Sentry's timings show Verify is often slower.
9. **Anyone can spend the global OTP budget** (security review; accepted by the owner 2026-12-18). At 5 starts per account a day, about 40 confirmed accounts can use the 200 a day and block every new verification for up to 24 hours; alerts on already verified phones and push keep working. Detection: the global-cap Sentry report (decision 5). Response: the owner raises `OTP_CAP_GLOBAL_DAY` for the day and looks at the accounts behind the rows. No tighter cap for new accounts.
10. **One unbound code can still reach the old phone** (security re-review). Between the after-response re-read of a `RESERVED` row and Verify answering, a `PATCH` or account deletion can land; that one code SMS still goes to the phone the account just dropped. It can't verify anything: the row is closed and the conditional write stores no id. Bounded by the account caps.

## Consequences

- Before go-live nothing changes for users: SMS isn't configured, start answers `503` and the app keeps saving the phone with `PATCH`.
- At go-live **every visitor must verify** before SMS alerts. Push keeps working for everyone.
- One more after-response sweep step, one table, two enums and one column on `User`, plus QM-215's column on `QueueEntry`.
- Twilio cost grows by at most 200 verifications a day (the global cap), plus whatever QM-215's desk codes use.
- The QM-213 helpers become shared infrastructure for alerts and OTP. Changes to the lock order or the counting predicate must hold for both.

## Owner decisions (2026-12-18)

- **Dev verification:** a fake Verify provider on dev only, gated as in decision 6.
- **QM-75:** a verified phone change applies to active tickets automatically.
- **Go-live:** raise `MIN_APP_VERSION` to the verify-capable app version.
- **Global-budget denial of service:** accepted (risk 9).
- **180-day re-verification:** filed as [QM-218](https://babe8901-jira.atlassian.net/browse/QM-218).

## Open questions for the owner

1. **Verify in India** (the owner is asking Twilio): confirm that the Verify service delivers to Indian numbers without a DLT OTP template of our own, and that a Restricted API Key can be granted Verify permissions. If the key can't, use a Standard API Key scoped to this project, never the Auth Token. Also confirm how Verify reuses a pending verification for a second start to the same number (same `VE...` id and code across accounts?), which decision 2, decision 3's mapping and risk 1 assume.
