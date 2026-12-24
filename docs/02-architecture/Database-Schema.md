# Database Schema Design (`QM-8`)

> **Jira Traceability**: `QM-8` (Set up PostgreSQL and Prisma schema with initial migrations)

---

## Privacy, Concurrency & Multi-Tenancy Rules

1. **Token Uniqueness & Concurrency**: `QueueEntry` enforces `@@unique([locationId, queueDate, tokenNumber])`. Token allocation must run inside a `prisma.$transaction` locking the `ServiceLocation` row (`SELECT ... FOR UPDATE`) or using an atomic daily counter so concurrent online + walk-in requests never collide.
2. **Timezone-Safe Queue Dates**: `queueDate` is computed using `ServiceLocation.timezone` (e.g., `Asia/Kolkata`), never server-local/UTC midnight.
3. **PII & Non-PHI Policy (GDPR / India DPDP Act 2023)**:
   - Walk-in intake captures `smsConsent` before dispatching SMS/WhatsApp, and only while walk-in alerts can run and the phone is an Indian mobile. A walk-in is texted only once its visitor also read back a desk code (`QueueEntry.phoneVerifiedAt`, QM-215).
   - Online joins send the visitor's own choice from the "Text me when my turn is near" switch, which starts off (QM-57). `GET /api/v1/queue/my` returns `smsConsent` on the visitor's own entries only; staff endpoints never return it.
   - `QueueEntry.notes` is strictly for **non-clinical operational notes** (e.g., *"requested callback"*, *"wheelchair needed"*), never medical diagnoses/PHI.
   - Support soft-delete (`deletedAt`) and PII anonymization (`anonymizedAt`) for retention compliance.
4. **Clinic review (QM-81, [ADR-007](ADR-007-Clinic-Review.md))**: `Organization.reviewStatus` (`PENDING` by default, so a new clinic fails closed), `reviewedAt`, `reviewReasonCode` and `reviewNote`. Every visitor path filters on one rule, `VISITOR_VISIBLE_LOCATION` in `apps/api/src/lib/locations/visibility.ts` (location not deleted, clinic not deleted and `APPROVED`); staff paths don't. Only `apps/api/scripts/review-clinics.ts` changes the status, each change with an `ORG_APPROVED` / `ORG_REJECTED` / `ORG_SUSPENDED` audit row (no free text). Migration `20261212090000_add_organization_review` set every clinic that existed to `APPROVED` and wrote one `ORG_REVIEW_BACKFILLED` row. Location audit rows for the founder: `LOCATION_CREATED` (name, address, time zone), and one row per changed field with `from`/`to`: `LOCATION_RENAMED`, `LOCATION_ADDRESS_CHANGED`, `LOCATION_TIMEZONE_CHANGED`.
   - **DPDP data inventory additions**: (a) `Organization.reviewNote`, the founder's note to the clinic owner, shown only to that owner by `GET /auth/me`; cleared when the owner's account is deleted (`deleteAccountData`). The reason code is a fixed list and the clinic's status stays (it is about the clinic, not the person). (b) The founder notification email (to `FOUNDER_REVIEW_EMAIL`, through Resend) holds the clinic's name, category, location count, creation time and the **owner's email address**; no phone number and no links. It isn't stored by the API. Server logs about it hold ids and outcome codes only. (c) **Retention of location names and addresses in the audit log**: `LOCATION_CREATED` (name, address, time zone) and `LOCATION_RENAMED` / `LOCATION_ADDRESS_CHANGED` / `LOCATION_TIMEZONE_CHANGED` (`from`/`to`) keep the clinic's location names and addresses, old values included, for as long as the audit log keeps its rows. Nothing prunes it today, so that is indefinitely, also after the location is deleted. They describe the clinic, not a person: deleting the owner's account sets the rows' `actorId` to null and keeps the rows. If an owner typed personal data into a name or address, deleting it on request means deleting those rows by `entityId`.
   - **Notification failure text (QM-151)**: `NotificationLog.errorMessage` holds a fixed code (`NotificationErrorCodeSchema`), never a provider's or an error's text. When a send throws, its message text goes nowhere: the Render server log and Sentry get only the log row's id, channel, kind, the code, the error's class name and a system error code such as `ECONNREFUSED`, none of them personal data. Rows written before QM-151 held raw text or `TWILIO_HTTP_<status>`/`PUSH_HTTP_<status>`; the data migration `20261212100000_rewrite_notification_error_codes` (QM-159) rewrites them to the codes the API already maps them to on read (`toNotificationErrorCode`), walk-ins included. It is complete only if QM-151's code is already serving when it runs. If both ship in one release, the API from before QM-151 keeps serving from the migration until the deploy (the owner's approval of the branch move, then the Render deploy) and can store raw text meanwhile. Those rows stay mapped on read, and are rewritten at rest by a second, identical migration, `20261212110000_rewrite_notification_error_codes_again` (QM-169), which ships in the release after the one carrying QM-151 and QM-159. Until that release is in production this is an accepted residual risk. The nightly backups taken before the rewrite still hold the old text; they age out on their retention schedule (30 days under Object Lock, then deleted a day later; `docs/03-devops/Production-Deployment.md`, "Database backups"), and Neon's own history keeps about a day. So none is left about 31 days after the last rewrite reaches production. Error text sent to Sentry or the Render log before QM-151 is outside this table: QM-160 and those services' retention cover it.
   - **What alerts send to providers (QM-129, DPDP s.6(1) data minimisation)**: Twilio (SMS and WhatsApp) gets the ticket account's current verified phone (`User.phone` while `phoneVerifiedAt` is set, read at send time, QM-214), never `QueueEntry.phoneNumber`; for a walk-in, the ticket's own `phoneNumber`, only once a desk code confirmed it (`QueueEntry.phoneVerifiedAt`, QM-215). It gets that number and a fixed message whose only variables are `tokenNumber` and the count ahead. It never gets `QueueEntry.patientName` (typed by staff on a walk-in, copied from `User.name` on a join) or `ServiceLocation.name`, so neither is kept in Twilio's message logs, and a mistyped number learns of no clinic visit. The push webhook gets the account's `userId`, the token, the count ahead and `ServiceLocation.name` (control and format characters removed, at most 60 characters, read at send time); never `patientName`. The dispatcher doesn't read `patientName`.
   - **Recipient hash (QM-213)**: `NotificationLog.recipientHash` is an HMAC-SHA-256 of the SMS or WhatsApp destination number, keyed from `JWT_SECRET` for this one purpose (label `qm:notifications:recipient:v1`). It is pseudonymous personal data, keyed rather than irreversible: whoever holds the secret can check whether a given number was texted, or recover a number by trying every Indian mobile number (about 4 billion, minutes of work); without the secret nobody can. Purpose: the per-phone cap (6 a day), which must hold across accounts and after an account is deleted and its holder rejoins (fraud prevention, DPDP s.7(i)-style legitimate use; QM-72's accepted residual risk). Retention: 48 hours from the send, then nulled by `sweepRecipientHashes`, which runs after alert dispatches at most every 10 minutes per API process, so a period with no dispatches delays it until the next one (accepted residual risk; the privacy notice says "about 48 hours"). The nightly backups keep the column as of their night for their retention (30 days under Object Lock, then deleted a day later; Production-Deployment.md, "Database backups"), so a hash can survive in a backup for about 31 days, like `errorMessage` above. `deleteAccountData` deliberately leaves it, so the hash outlives the account by up to 48 hours; it clears the ticket's phone and the row's `providerMessageId` and `errorMessage` as before. Migration `20261218090000_add_notification_recipient_hash` adds the column and indexes only (no backfill); rows from before it have no hash and don't count toward the per-phone cap. Refused text alerts write a `NOTIFICATION_SUPPRESSED` audit row with `{ channel, kind, reason }` only, never the number.
   - **Phone verification (QM-214, ADR-008)**: `User.phoneVerifiedAt` (a time, for the life of the account) and one `PhoneVerification` row per code start (migration `20261219090000_add_phone_verification`, additive). A row holds the E.164 `phone` and Twilio Verify's `verificationSid` only while it is open: at most 10 minutes plus one sweep interval, and they are nulled at once on success, a newer start, a phone change (`PATCH /auth/me`), a failed send or account deletion; a row a cap suppressed never holds the phone. The keyed `phoneHash` (the QM-213 recipient hash), status, error code, check count and times stay until the after-response sweep deletes the row 48 hours after it was made (it runs only while the API gets traffic, accepted). No code is ever stored, by us or in logs; logs and Sentry carry row ids and fixed codes only. Audit rows `PHONE_VERIFIED` and `PROFILE_PHONE_UPDATED` (`metadata.verificationCleared`) hold no phone. Purpose: deciding where SMS alerts go, nothing else; never a sign-in or recovery factor (an allowlist test enforces which modules may read it). Processor: Twilio receives the phone to send the code and keeps its Verify logs under its own retention. Deletion: `deleteAccountData` nulls the account's rows' phone and Verify id, the foreign key sets `userId` null, and the hash stays up to 48 hours so the per-phone cap survives deleting and signing up again (QM-72 accepted risk). Backups keep the table as of their night for about 31 days, like the recipient hash above.
   - **Walk-in desk code (QM-215, ADR-008)**: `QueueEntry.phoneVerifiedAt` (a time, kept with the ticket) says the visitor read back a code sent to that ticket's `phoneNumber`; nothing is kept beyond the ticket. Its `PhoneVerification` rows (`purpose = WALK_IN`, migration `20261224090000_add_walk_in_phone_code`, additive) hold no `userId`; they add `queueEntryId` and `organizationId` for the caps and follow the retention above: the phone and Verify id at most 10 minutes plus one sweep, the rest 48 hours. Deleting the ticket or organization keeps the row, unlinked, until then. When staff turn the ticket's alerts off (QM-227), `smsConsent` becomes false, `phoneVerifiedAt` null and an open code's phone and Verify id are erased at once. Audit rows `WALK_IN_CODE_REQUESTED`, `WALK_IN_PHONE_CONFIRMED` and `QUEUE_ALERTS_CONSENT_CHANGED` hold the staff member's id and the ticket's, never the phone. Purpose: sending that visit's turn alerts. Processor: Twilio, as above.
   - **Walk-in retention (QM-228, QM-233)**: a walk-in has no account to delete, so the sweep `eraseOldWalkInDetails` (`apps/api/src/lib/queue/walkInRetention.ts`) removes the name, phone, age, gender and visit notes 90 days after the visit (owner decisions, 2026-12-24). It sets `patientName` to `Name removed`, `phoneNumber` to `""`, `age`, `gender` and `notes` to null, and `anonymizedAt`, and nulls `NotificationLog.providerMessageId` of the ticket's alerts, which can be looked up to the number at Twilio.
     - **The clock** is `queueDate`, the clinic day every ticket has, so a ticket nobody finished is covered too, whatever its status. A ticket is due once the UTC date is more than 90 days after it: from 05:30 in India on the 91st day, after 90 whole days. In a time zone far west of UTC that can be about half a day short of 90.
     - **Rows**: `entryType = WALK_IN` with no `userId`, deleted locations included. Online tickets are never touched; they follow `deleteAccountData`. A due ticket is one with something left to remove: `anonymizedAt` is null, or `age`, `gender` or `notes` isn't. So tickets whose name and phone the sweep removed before QM-233 are covered too, and get a new `anonymizedAt`.
     - **What stays**: token, status, times and everything Insights reads, `updatedAt`, `smsConsent`, `phoneVerifiedAt` and `idempotencyKey` (an old key then answers `409`, never a second ticket).
     - **How it runs**: a step of the after-response sweep (`sweepSendLedgersThrottled`), at most every 10 minutes per API process, after joins, walk-ins, calls, status moves, cancellations and phone codes (not Close day or viewing); no cron, since the free host sleeps. At most 20 statements of 500 tickets, oldest first, each its own transaction with `FOR UPDATE SKIP LOCKED`, so it holds few locks briefly, can be repeated, and two instances take different tickets. Partial index `QueueEntry_walk_in_details_due_idx` on `queueDate`, holding only walk-ins with something left to remove (migration `20261224150000_add_walk_in_details_due_index`), so a run costs the same however many tickets are already erased. The Prisma schema names it only in a comment (declaring a partial index needs a preview feature), and its condition must stay the one in `dueWalkIns`. The earlier index `(entryType, anonymizedAt, queueDate)` (`20261224120000_add_walk_in_retention_index`) stays for the API version before QM-233.
     - **Other copies**: `PhoneVerification` and `recipientHash` follow their 10 minutes and 48 hours above; walk-in audit rows hold ids, tokens and statuses, never the name, phone, age, gender or notes; `errorMessage` is a fixed code. Backups hold erased details for about 31 more days and Neon's history for about a day; a restored copy is erased again by the first sweeps that run against it.
     - **Accepted residual risks**: with no queue activity the sweep waits for the next; a direct API call can put free text in a removal's audit `metadata.reason` (the app sends only a fixed one); Twilio keeps its own message logs under its own retention.
   - **Provider message id (QM-161)**: `NotificationLog.providerMessageId` (a Twilio message SID or push id) stays on the server. No API response returns it, neither to the visitor nor to staff, and account deletion clears it for the account's entries.
5. **Database-maintained columns**: `QueueEntry.visitStartedAt` (QM-89) is written only by the trigger `QueueEntry_track_visit_start` (migration `20261211090000_add_visit_started_at`) on every status change, so no code path can skip it. The Prisma schema can't show the trigger; never set the column from the app. Rules and rationale: [ADR-006](ADR-006-Stored-Visit-Start.md).
6. **Idempotency keys are scoped in the stored value (QM-152)**: `QueueEntry.idempotencyKey` stays one globally unique column, and each route writes a scoped value: a visitor's join `join:<userId>:<key>`, a walk-in `walkin:<staffId>:<key>`. Another account's key is then an unused key, so the join never answers a `409` that reveals it exists. A composite unique on `(userId, idempotencyKey)` was rejected: walk-ins and the entries of deleted accounts have a null `userId`, and PostgreSQL treats nulls as distinct, so walk-in keys would lose their uniqueness (`NULLS NOT DISTINCT` can't be written in the Prisma schema, and would make deletions collide). No migration: keys stored raw before QM-152 stay as written. User ids (cuids) hold no `:`, so a scoped key can equal another account's scoped key only if both are the same account; it could equal a raw key only if someone stored `join:<that account's id>:<its future key>` before the deploy. A join retried across the deploy can't replay its raw key; the duplicate guard (`ALREADY_IN_QUEUE`) answers it while that entry is active, and if it has ended a new ticket is issued. Account deletion sets the account's own join keys to null, since they hold its id, and (QM-172) the keys of walk-ins the account created as staff, which start with `walkin:<its id>:` and have a null `userId`; the walk-in rows themselves stay. That prefix match escapes LIKE's `%` and `_` in the id (Prisma's `startsWith` doesn't), so it can't reach another staff member's keys. The unique btree index on the column has no `text_pattern_ops`, so under a collation other than C the match is a sequential scan of `QueueEntry`, accepted for a rare operation at this size. Accepted residual risks: a staff member working a walk-in they issued while their own deletion runs can hit a deadlock that aborts one of the two requests (nothing half-done; a retry succeeds); and the deleted account's id, a pseudonymous cuid, stays on purpose in audit rows' `entityId` (`ACCOUNT_DELETED`, `OPERATOR_INVITED` and `OPERATOR_REMOVED` as `<locationId>:<userId>`, `OPERATOR_INVITE_CANCELLED`, `PROFILE_PHONE_UPDATED`), none of which holds personal data after deletion.

---

## Core Schema (PostgreSQL / Prisma)

```prisma
enum Role {
  USER
  OPERATOR
  SERVICE_PROVIDER
}

enum Gender {
  MALE
  FEMALE
  OTHER
}

enum QueueStatus {
  WAITING
  NOTIFIED
  IN_PROGRESS
  COMPLETED
  CANCELLED
  NO_SHOW
  EXPIRED   // not reached before the clinic day ended (QM-62)
}

enum EntryType {
  ONLINE
  WALK_IN
}

enum NotificationChannel {
  PUSH
  SMS
  WHATSAPP
}

enum NotificationStatus {
  PENDING
  SENT
  FAILED
}

enum NotificationKind { // QM-68
  APPROACHING
  CALLED
}

enum OrganizationReviewStatus { // QM-81, ADR-007
  PENDING
  APPROVED
  REJECTED
  SUSPENDED
}

model Organization {
  id        String   @id @default(cuid())
  name      String
  slug      String   @unique
  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt
  deletedAt DateTime?

  reviewStatus     OrganizationReviewStatus @default(PENDING) // QM-81: visitors see APPROVED only; changed only by scripts/review-clinics.ts
  reviewedAt       DateTime?
  reviewReasonCode String?                 // one of REVIEW_REASON_CODES (@qm/shared), for REJECTED or SUSPENDED
  reviewNote       String?  @db.VarChar(500) // the founder's note to the owner (personal data; cleared on account deletion)

  members   ServiceProviderProfile[]
  locations ServiceLocation[]

  @@index([reviewStatus])
}

model User {
  id           String    @id @default(cuid())
  name         String
  email        String    @unique
  passwordHash String
  dob          DateTime?
  phone        String?   // E.164 (QM-33). Required at USER self-registration (QM-30); optional for providers/operators
  role         Role      @default(USER)
  isVerified   Boolean   @default(false) // unused; QM-112 records confirmation in emailVerifiedAt
  emailVerifiedAt DateTime? // QM-112: when the holder proved they own the address (sign-up link, or any set-password link); backfilled with createdAt for accounts before QM-112, except unaccepted invites. Written, not yet read: backfill accounts created between migrate and deploy before gating on it
  pendingInviteAt DateTime? // QM-67: invited operator who has not set a password yet; cleared whenever a known password is written
  operatorOrganizationId String? // QM-67: the organization an OPERATOR account belongs to (the one that invited it); FK to Organization, SetNull
  phoneVerifiedAt DateTime? // QM-214 (ADR-008): when the current phone was proved by a one-time code; null = unverified. Cleared by trigger on any phone change, forced null on insert
  createdAt    DateTime  @default(now())
  updatedAt    DateTime  @updatedAt
  deletedAt    DateTime?

  serviceProfile      ServiceProviderProfile?
  operatorAt          LocationOperator[]
  queueEntries        QueueEntry[]
  refreshTokens       RefreshToken[]
  passwordResetTokens PasswordResetToken[]
  auditLogs           AuditLog[]
  phoneVerifications  PhoneVerification[] // QM-214
}

// QM-214 (ADR-008): one row per code start: the pending verification and the OTP send ledger.
model PhoneVerification {
  id              String   @id @default(cuid())
  purpose         PhoneVerificationPurpose    // ACCOUNT, or WALK_IN for a walk-in ticket's desk code (QM-215)
  userId          String?  // FK User, onDelete SetNull: the caps keep counting after deletion
  queueEntryId    String?  // QM-215: FK QueueEntry, onDelete SetNull; WALK_IN only
  organizationId  String?  // QM-215: FK Organization, onDelete SetNull; WALK_IN only, for its daily cap
  phone           String?  // E.164; never on a SUPPRESSED row; nulled when the row fails or closes
  phoneHash       String   // the keyed recipient hash, same as NotificationLog.recipientHash
  sendStatus      PhoneVerificationSendStatus // RESERVED, SENT, FAILED, SUPPRESSED
  errorCode       String?  // fixed code (NotificationErrorCodeSchema, PHONE_CAP, GLOBAL_CAP)
  verificationSid String?  // Twilio Verify's VE... id; nulled when the row closes
  checkCount      Int      @default(0) // every check, whatever the status; 5 per row
  expiresAt       DateTime // createdAt + 10 minutes
  consumedAt      DateTime?
  supersededAt    DateTime?
  createdAt       DateTime @default(now())

  @@index([userId, createdAt])
  @@index([queueEntryId, createdAt])
  @@index([organizationId, createdAt])
  @@index([phoneHash, createdAt])
  @@index([createdAt])
}

model RefreshToken {
  id        String    @id @default(cuid())
  userId    String
  user      User      @relation(fields: [userId], references: [id], onDelete: Cascade)
  tokenHash String    @unique
  expiresAt DateTime
  revokedAt DateTime?
  createdAt DateTime  @default(now())

  @@index([userId])
}

// QM-112: a sign-up waiting for its confirmation link. Not an account: it holds no address (no unique
// email), several may wait for one address, and it lapses with its 24-hour link. Using the link creates
// the User; the after-response sweep deletes it a day after its link expired.
model PendingSignup {
  id                 String    @id @default(cuid())
  email              String
  name               String
  chosenPasswordHash String    // scrypt; moved to User.passwordHash on confirmation, then cleared
  dob                DateTime?
  phone              String?
  role               Role
  organizationName   String?
  category           String?
  tokenHash          String    @unique // SHA-256 of the link's token
  expiresAt          DateTime
  usedAt             DateTime?
  createdAt          DateTime  @default(now())

  @@index([email])
}

model PasswordResetToken {
  id        String    @id @default(cuid())
  userId    String
  user      User      @relation(fields: [userId], references: [id], onDelete: Cascade)
  tokenHash String    @unique
  expiresAt DateTime
  usedAt    DateTime?
  createdAt DateTime  @default(now())

  @@index([userId])
}

model ServiceProviderProfile {
  id             String       @id @default(cuid())
  userId         String       @unique
  user           User         @relation(fields: [userId], references: [id], onDelete: Cascade)
  organizationId String
  organization   Organization @relation(fields: [organizationId], references: [id], onDelete: Cascade)
  category       String       // e.g., "Clinic", "Hospital", "Salon", "College"
  specialty      String?
  bio            String?
}

model ServiceLocation {
  id              String       @id @default(cuid())
  organizationId  String
  organization    Organization @relation(fields: [organizationId], references: [id], onDelete: Cascade)
  name            String
  address         String?
  timezone        String       @default("Asia/Kolkata")
  isQueueOpen     Boolean      @default(true)
  closedOn        DateTime?    @db.Date // QM-67: queue day ended with "Close day"; applies to that day only
  notifyThreshold Int          @default(2)
  createdAt       DateTime     @default(now())
  deletedAt       DateTime?

  operators    LocationOperator[]
  queueEntries QueueEntry[]
}

model LocationOperator {
  id         String          @id @default(cuid())
  locationId String
  location   ServiceLocation @relation(fields: [locationId], references: [id], onDelete: Cascade)
  userId     String
  user       User            @relation(fields: [userId], references: [id], onDelete: Cascade)
  isActive   Boolean         @default(true) // QM-67: false once the provider removes the operator; set back by a re-invite

  @@unique([locationId, userId])
}

model QueueEntry {
  id               String            @id @default(cuid())
  locationId       String
  location         ServiceLocation   @relation(fields: [locationId], references: [id], onDelete: Restrict)
  userId           String?           // Nullable for unregistered walk-ins
  user             User?             @relation(fields: [userId], references: [id], onDelete: SetNull)

  patientName      String
  gender           Gender?
  age              Int?
  phoneNumber      String
  smsConsent       Boolean           @default(false)
  phoneVerifiedAt  DateTime?         // QM-215 (ADR-008): when a walk-in's visitor read back the desk code; null on online tickets
  idempotencyKey   String?           @unique // QM-152: stored scoped, "join:<userId>:<key>" or "walkin:<staffId>:<key>"; cleared on account deletion

  tokenNumber      Int
  queueDate        DateTime          @db.Date
  entryType        EntryType         @default(ONLINE)
  status           QueueStatus       @default(WAITING)
  notes            String?           // Non-clinical operational notes only
  notifiedAt       DateTime?
  calledAt         DateTime?         // QM-68: last call (WAITING/NOTIFIED -> IN_PROGRESS); a new value is a new call
  visitStartedAt   DateTime?         // QM-89: start of the visit Insights times; set by a database trigger only (ADR-006)
  completedAt      DateTime?
  anonymizedAt     DateTime?         // name, phone, age, gender, notes removed: account deletion (QM-50) or walk-in retention (QM-228, QM-233)
  createdAt        DateTime          @default(now())
  updatedAt        DateTime          @updatedAt

  notifications    NotificationLog[]

  @@unique([locationId, queueDate, tokenNumber])
  @@index([locationId, queueDate, status])
  @@index([entryType, anonymizedAt, queueDate]) // QM-228; since QM-233 the sweep uses a partial index (SQL only)
}

model NotificationLog {
  id                String              @id @default(cuid())
  queueEntryId      String
  queueEntry        QueueEntry          @relation(fields: [queueEntryId], references: [id], onDelete: Cascade)
  channel           NotificationChannel
  kind              NotificationKind    @default(APPROACHING) // QM-68: APPROACHING ("turn is near") | CALLED ("it's your turn")
  status            NotificationStatus  @default(PENDING)
  providerMessageId String?
  errorMessage      String?             // QM-151: a fixed code (NotificationErrorCodeSchema); older rows rewritten by QM-159
  recipientHash     String?             // QM-213: HMAC-SHA-256 of the text alert's E.164 number; null for push; nulled after 48 hours
  createdAt         DateTime            @default(now())

  @@index([queueEntryId])
  @@index([recipientHash, createdAt]) // QM-213: per-phone cap
  @@index([createdAt])                // QM-213: global cap and the 48-hour sweep
}

model AuditLog {
  id         String   @id @default(cuid())
  actorId    String?
  actor      User?    @relation(fields: [actorId], references: [id], onDelete: SetNull)
  action     String   // e.g., "OPERATOR_INVITED", "WALKIN_CREATED", "NOTES_UPDATED"
  entityType String
  entityId   String
  metadata   Json?
  createdAt  DateTime @default(now())

  @@index([entityType, entityId])
}
```
