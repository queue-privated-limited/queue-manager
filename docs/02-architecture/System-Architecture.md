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
         ├── GET /api/v1/health (DB readiness & uptime check)
         ├── Auth Service (Register, Invite Operator, Login, Refresh, Forgot Password)
         ├── Queue Engine (Idempotent Join, Walk-in Add, Next/Call, Complete + Notes)
         ├── Insights Service (Daily served, avg wait time)
         └── Notification Dispatcher (Expo Push / SMS / WhatsApp + NotificationLog)
               │
               ▼
         [ PostgreSQL (Prisma) ] + [ Expo Push / SMS / WhatsApp Provider ]
```

---

## 2. Security, RBAC & Onboarding Guardrails

- **Public Self-Registration**: Only `USER` and `SERVICE_PROVIDER` (creates an `Organization`, subject to verification) can self-register. **`OPERATOR` accounts are invite-only**—created/invited by an `Organization` `SERVICE_PROVIDER` and bound via `LocationOperator` (preventing unauthorized walk-in/queue access).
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
```

- **`EXPIRED` (QM-62)** is terminal and is not a no-show; insights count it separately (`expiredCount`). It was added in its own release *before* any code writes it, because the Prisma client of an older API version rejects enum values it doesn't know. That is expand/contract for enum values.

- **Position Calculation**: Ordered by `(tokenNumber ASC)` per `(locationId, queueDate)` where `queueDate` uses `ServiceLocation.timezone`.
- **Queue day (QM-62)**: a location's queue day runs **04:00 to 04:00 local** (`QUEUE_DAY_START_HOUR`), so a clinic running past midnight keeps its queue; tokens taken 00:00–04:00 belong to the previous day.
- **Day close (QM-62)**: active entries (`WAITING`, `NOTIFIED`, `IN_PROGRESS`) from an earlier queue day become `EXPIRED`. This runs lazily, with no cron, at the start of the desk view, call-next, a join or walk-in (inside its transaction), and a visitor's `/queue/my`. The update and its `QUEUE_DAY_EXPIRED` audit row are atomic, and live views refresh after commit. Deleting a location expires its active entries in the delete transaction, with an audit row. A patient still `IN_PROGRESS` at 04:00 is expired too. Visitors see "Your token N at X closed before you were served." A manual "Close day" control comes with clinic management (QM-67).
- **Notification Trigger (`Should notify user?`)**: When a user's remaining position ahead drops to `<= notifyThreshold` and `notifiedAt IS NULL`, dispatch Push (if registered) and/or SMS/WhatsApp (if `smsConsent = true`), record in `NotificationLog`, and mark `NOTIFIED`.
