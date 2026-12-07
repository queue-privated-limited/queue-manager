# Product Requirements Document (PRD) — Queue Manager (`QM`)

> **Jira Traceability**: `QM-1`..`QM-5` (Epics), `QM-6`..`QM-17` (Stories)

---

## 1. Vision & Problem Statement

Physical queues in clinics, hospitals, salons, colleges, and public service centers waste hours of customer time and create operational chaos for staff. **Queue Manager (`QM`)** provides a unified digital queue and appointment platform where:
- **Users** can join queues remotely, see live queue positions, and receive Push/SMS/WhatsApp turn alerts.
- **Operators** (invited by verified Service Providers) can register walk-ins in seconds alongside pre-booked users.
- **Service Providers** can call the next person, record optional operational visit notes, step in when an operator is absent, and view operational insights.

---

## 2. MVP Scope — `v0.1.0`

| Module | In Scope (MVP `v0.1.0`) | Out of Scope (Post-MVP `v1.1+`) |
| :--- | :--- | :--- |
| **Auth & Onboarding** | Email/password signup (`USER`, `SERVICE_PROVIDER`), invite-only `OPERATOR` onboarding, login, forgot password | OAuth social login, self-serve billing/subscriptions |
| **Organizations & Locations** | `Organization` + `ServiceProviderProfile` + `ServiceLocation` (`timezone`, queue open/close toggle) | Geo-fenced auto-check-in, map discovery |
| **User Queueing** | Select service location, idempotent appointment/queue join, view live queue position | Online payments / booking fees |
| **Operator Desk** | Add walk-in user (`name, gender, age, number, smsConsent`), view live queue list & positions | Multi-counter routing rules |
| **Service Provider Desk** | View queue, call/wait for user, complete appointment, optional **non-clinical** operational notes, `operator absent` walk-in add | Full EMR / clinical diagnosis / prescription builder |
| **Notifications** | Turn-approaching trigger (`Should notify user?`) via **Expo Push + SMS/WhatsApp** (`NotificationLog`) | Multi-language template builder |
| **Insights** | Basic stats over the last 7 or 30 clinic days (served count, average wait and visit time, no-show rate) on `Insights` tab; definitions in `KPIs-and-Analytics.md` §3 | Predictive ML wait-time forecasting |

---

## 3. Feature Prioritization

- **P0 (Must-Have for Launch)**:
  1. Role-based Auth, RefreshToken rotation & RBAC (`QM-9`)
  2. Multi-tenant PostgreSQL + Prisma schema & migrations (`QM-8`)
  3. Service Location & Queue core API + Expo mobile UI (`QM-10`–`QM-13`)
  4. Live queue position updates (`QM-14`)
- **P1 (Launch-Ready Polish)**:
  5. Expo Push + SMS/WhatsApp notification integration (`QM-15`)
  6. Service Provider `Insights` tab & operational notes (`QM-13`, `QM-16`)
- **P2 (v1.1+)**:
  7. Advanced analytics dashboard & load/performance benchmarking

---

## 4. Product Roadmap & Milestones (4 Sprints)

| Milestone | Target | Key Deliverables |
| :--- | :--- | :--- |
| **M0: Foundation & Auth/DB** | Sprint 1 (`QM-6`–`QM-9`) | ADLC/Docs-as-Code, Expo + Next.js API monorepo + CI, Prisma schema, Auth/RBAC |
| **M1: Core Queue Engine** | Sprint 2 (`QM-10`–`QM-13`) | Organization/Location CRUD, User Queue Join, Operator Walk-in, Provider Desk |
| **M2: Real-Time, Alerts & Insights** | Sprint 3 (`QM-14`–`QM-16`) | SSE/polling live updates, Push/SMS/WhatsApp dispatcher, Provider `Insights` tab |
| **M3: QA & `v0.1.0` Launch** | Sprint 4 (`QM-17`) | RNTL/Maestro E2E tests, demo seed data, staging smoke test, `v0.1.0` release |
