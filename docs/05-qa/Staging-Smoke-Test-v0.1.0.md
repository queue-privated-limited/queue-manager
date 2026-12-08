# Staging Smoke-Test Checklist — Queue Manager `v0.1.0`

## Pre-Flight
1. Apply database migrations: `npm run db:deploy --workspace=@qm/api`
2. Seed demo data: `npm run db:seed --workspace=@qm/api`
3. Verify health endpoints: `GET /api/v1/health` returns `200 { "status": "ok", ... }` (liveness), and `GET /api/v1/health/ready` returns `200 { "status": "ok", "db": "connected", "schema": "current" }` (QM-66, QM-106).

## Multi-Role Smoke Flows
1. **Service Provider (`provider@rohikar-clinic.example`)**
   - `POST /api/v1/auth/login` returns `200` with `role: "SERVICE_PROVIDER"` and `organizationId`.
   - `GET /api/v1/queue/locations` lists `Andheri West OPD`.
   - `GET /api/v1/insights?range=7d` returns `200` with non-PII KPIs.
2. **User (`rohit@example.com`)**
   - `POST /api/v1/auth/login` returns `200` with `role: "USER"`.
   - `GET /api/v1/locations?openOnly=true` lists `Andheri West OPD`.
   - `POST /api/v1/queue/join` returns `201` (or `200` on idempotent replay) and `GET /api/v1/queue/my` shows live `positionAhead`.
   - Confirm `403` when calling `POST /api/v1/queue/walk-in`, `POST /api/v1/queue/call-next`, or `GET /api/v1/insights`.
   - Profile (`QM-31`): `GET /api/v1/auth/me` returns `name`, `email`, `role` and `phone`. `PATCH /api/v1/auth/me` with `{ "phone": "+91..." }` updates only the caller's phone (`400` if invalid, `401` without a token). The Profile tab shows the account details and saves the phone.
3. **Operator (`operator@rohikar-clinic.example`)**
   - `POST /api/v1/auth/login` returns `200` with `role: "OPERATOR"`.
   - `POST /api/v1/queue/walk-in` issues next token and `GET /api/v1/queue/live` displays active queue without `phoneNumber`.
   - `POST /api/v1/queue/call-next` advances next `WAITING`/`NOTIFIED` token to `IN_PROGRESS`; `PATCH /api/v1/queue/:id/status` marks `COMPLETED` with `notes`.
   - Confirm `GET /api/v1/queue/:id/notifications` returns `NotificationLog` entries without PII.
   - Walk-in intake (QM-65): issue a token with no phone and alerts off; the "Token issued" card shows its number. Then enter a phone already used by an active token today: a warning names that token, and "Issue another token" issues one anyway.
   - Undo and bring back (QM-64): Start a token, then tap Undo within 10 seconds; it's back in line. Mark a token missed; it appears under "Missed today" with "Bring back", which restores its original token. Over 30 minutes after being missed, the row offers "Add to end of line" instead, which gives a new token at the end. Remove a token: an inline confirmation appears first, and the visitor's ticket then reads "Ticket cancelled".
4. **SSE Stream**
   - `GET /api/v1/queue/stream?locationId=seed-loc-rohikar-main` emits `event: connected` and `event: queue.updated` on queue mutations.
   - Two clinics and bring back (QM-90, QM-91): as a visitor, join two clinics. At the desk of the one joined first, Start the visitor's token: that ticket shows "It's your turn" within a few seconds. Mark the visitor missed, then "Bring back": the ticket returns on the visitor's screen without a tap.
5. **Web App (QM-29, [ADR-002](../02-architecture/ADR-002-Web-Client-Expo-Web.md))**
   - Open the web URL at 360px, 768px and 1280px: no horizontal scrolling, and content is centered and capped at 720px.
   - Load `/login` and `/register` directly, then refresh each: the app renders (SPA rewrite), not a 404.
   - Sign in as each seeded role: login succeeds with no CORS errors in the console, the role tabs render, and the queue loads.
   - Desk shortcuts and chime (QM-73), in a desktop browser signed in as the operator: press `?` and the "Keyboard shortcuts" list opens; Esc closes it and focus is back on "Keyboard shortcuts (?)". With focus outside the form, `N` calls the next token, `C` completes it, `S` starts the next one in line, `X` marks the board token missed and `U` undoes that. `W` puts the cursor in the walk-in Name field, and typing "Nisha" there calls no one. Turn "Keyboard shortcuts on" off: `N` does nothing until it is turned back on, also after a reload. Click once anywhere on the desk, then join the queue as a visitor in another browser: the desk plays a two-note chime within a few seconds. Issuing a walk-in at the desk, bringing back a missed visitor, reloading or switching location plays no chime. Press `M`: the next visitor who joins plays no chime, also after a reload.
   - `curl -sI <web-url>` shows `x-content-type-options: nosniff`, `referrer-policy`, and `content-security-policy: frame-ancestors 'none'`.
   - A preflight from the web origin to `/api/v1/auth/login` returns `204` with `access-control-allow-origin: <web-url>`; one from any other origin returns no allow headers.
