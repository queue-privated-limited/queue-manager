# Staging Smoke-Test Checklist — Queue Manager `v0.1.0`

## Pre-Flight
1. Apply database migrations: `npm run db:deploy --workspace=@qm/api`
2. Seed demo data: `npm run db:seed --workspace=@qm/api`
3. Verify health endpoint: `GET /api/v1/health` returns `200 { "status": "ok", "db": "connected" }`.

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
3. **Operator (`operator@rohikar-clinic.example`)**
   - `POST /api/v1/auth/login` returns `200` with `role: "OPERATOR"`.
   - `POST /api/v1/queue/walk-in` issues next token and `GET /api/v1/queue/live` displays active queue without `phoneNumber`.
   - `POST /api/v1/queue/call-next` advances next `WAITING`/`NOTIFIED` token to `IN_PROGRESS`; `PATCH /api/v1/queue/:id/status` marks `COMPLETED` with `notes`.
   - Confirm `GET /api/v1/queue/:id/notifications` returns `NotificationLog` entries without PII.
4. **SSE Stream**
   - `GET /api/v1/queue/stream?locationId=seed-loc-rohikar-main` emits `event: connected` and `event: queue.updated` on queue mutations.
