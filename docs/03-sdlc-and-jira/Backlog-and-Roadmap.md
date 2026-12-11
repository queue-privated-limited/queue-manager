# Backlog & Roadmap — Queue Manager (`QM`)

> **Jira Project**: `QM` (`https://babe8901-jira.atlassian.net/jira/software/c/projects/QM/boards/3`)

---

## Epics (`QM-1` .. `QM-5`)

| Jira Key | Epic | Goal |
| :--- | :--- | :--- |
| `QM-1` | **Foundation & Engineering Setup** | Repo, ADLC/SDLC, CI/CD, Expo + Next.js API + Shared TS monorepo, PostgreSQL + Prisma schema |
| `QM-2` | **Auth, Onboarding & RBAC** | Registration, invite-only `OPERATOR` onboarding, login, forgot password, JWT + RBAC guards |
| `QM-3` | **Core Queue & Appointment Engine** | Service locations, online booking, operator walk-in intake, provider desk + operational notes |
| `QM-4` | **Real-Time & Notifications** | Live queue position updates (SSE/polling) + Expo Push / SMS / WhatsApp turn alerts |
| `QM-5` | **Insights, QA & `v0.1.0` Launch** | Provider `Insights` tab, Vitest + RNTL/Maestro E2E tests, staging deploy, production launch |

---

## Sprint Roadmap

### Sprint 1 — Foundation & Auth/DB Core *(Done)*
- **`QM-6`** (`QM-1`): Initialize OPC SDLC, ADLC layer, Docs-as-Code, and CI templates *(Done)*
- **`QM-7`** (`QM-1`): Scaffold Expo + Next.js API TypeScript monorepo and CI pipeline *(Sub-tasks: `QM-18`, `QM-19`, `QM-20`)*
- **`QM-8`** (`QM-1`): Set up PostgreSQL and Prisma schema with initial migrations
- **`QM-9`** (`QM-2`): Implement role-based auth, registration, login, and RBAC guards

### Sprint 2 — Core Queue Flows *(`QM-3`)*
- **`QM-10`**: Implement service provider onboarding and `ServiceLocation` CRUD
- **`QM-11`**: Implement user queue join, appointment booking, and live position view
- **`QM-12`**: Implement operator fast walk-in intake and live queue list
- **`QM-13`**: Implement service provider desk, completion notes, and operator-absent fallback

### Sprint 3 — Real-Time, Notifications, Insights & `v0.1.0` *(`QM-4`, `QM-5`, Done)*
- **`QM-14`**: Implement live queue position updates via SSE and polling
- **`QM-15`**: Implement Push, SMS, and WhatsApp turn-approaching notifications
- **`QM-16`**: Build service provider `Insights` tab and event tracking
- **`QM-17`**: Add E2E test suite, demo seed data, staging smoke test, and `v0.1.0` release
- **`QM-21`** *(unplanned)*: Containerize API, PostgreSQL, and mobile stack with Node 26 LTS

### Sprint 4 — Production Deployment & `v0.2.0` *(Epic `QM-22`, Done)*
- **`QM-23`**: Release pipeline: GHCR image and GitHub Release deliverables on `v*` tags
- **`QM-24`**: Deploy `apps/api` to Render Free Tier with Neon PostgreSQL (Singapore)
- **`QM-25`**: Expo EAS build profiles and workflow for Android `.apk`/`.aab`

### Sprint 5 — Web App & `v0.3.0` *(Epic `QM-26`, Done)*
- **`QM-27`**: Enable Expo web build with responsive, keyboard-accessible layout
- **`QM-28`**: Allow the web origin through an API CORS allowlist
- **`QM-29`**: Deploy the web app to Render Static Site and smoke test, live at https://queue-manager-web-q4co.onrender.com
- **`QM-30`** *(bug)*: Require a phone number at `USER` registration so self-registered users can join queues

Refs: [ADR-002](../02-architecture/ADR-002-Web-Client-Expo-Web.md), [Web UX Spec](../01-product/Web-UX-Spec.md)

### Sprint 6 — Post-Launch Polish *(Done)*
- **`QM-31`**: Profile tab: account details and self-service phone update *(Done)*
- **`QM-32`** *(bug)*: Operator queue shows the empty state while loading or after a failed refresh
- **`QM-33`**: Validate phone numbers as E.164 across registration, profile, walk-in and queue join

### Sprints 7–11 *(Done)*

Jira holds each sprint's full ticket list; the [CHANGELOG](../../CHANGELOG.md) describes every released change, and [`changes/`](../../changes/README.md) every change merged since the last release.

- **Sprint 7 (`v0.4.0`)**: release v0.4.0, prepare the Google Play listing (everything not needing the Play account), clear the last expo-doctor warning.
- **Sprint 8 (`v0.5.0`)**: unblock the Play launch: account deletion (`QM-50`), real alert consent (`QM-57`), working password-reset email (`QM-56`).
- **Sprint 9 (`v0.6.0`)**: make a real clinic day work: lasting sessions (`QM-60`), safe deploys (`QM-61`), day close (`QM-62`), clear outcomes and undo (`QM-63`, `QM-64`), reliable walk-ins (`QM-65`), health monitoring (`QM-66`).
- **Sprint 10 (`v0.7.0`)**: a clinic owner manages their own clinic in the app, and the app stays fast and safe under real use.
- **Sprint 11 (`v0.8.0`)**: the Android app works properly on a real phone (`QM-92`–`QM-99`, `QM-111`), stronger passwords (`QM-100`), operator invites that lapse (`QM-104`); after the release, field errors that clear on edit (`QM-114`, ships in `v0.9.0`).

### Sprint 12 — Reliable in the waiting room, updatable installs *(Active, 2026-12-09 to 2026-12-23, target `v0.9.0`)*

**Goal**: visitors in a busy waiting room can rely on the app, installed apps can be kept up to date, and a new account must prove it owns its email.

- **`QM-102`** (P1, S): stop every waiting phone re-reading the clinic list on each queue update
- **`QM-71`** (P1, M): over-the-air updates for installed Android apps
- **`QM-116`** (P1, M): tell too-old installed apps to update instead of failing *(depends on `QM-71`)*
- **`QM-68`** (P2, M): signal "you're being called" in the app, and send a second "your turn" message
- **`QM-112`** (P2, M): confirm email ownership at sign-up
- **`QM-108`** *(bug, P3, S)*: false desk chime after a reconnect that races a desk action
- **`QM-115`** *(bug, P3, S)*: a phone number edited while saving is overwritten

**Not this sprint**: `QM-36` (Play listing; waits on the founder's Play Console account), `QM-72` (SMS/WhatsApp safeguards; needed only before Twilio goes live), and the other `QM-59` polish items.

---

## Platform Decisions

- **iPhone users use the web app (2026-12-04).** There's no App Store / TestFlight build for now, which avoids the $99/yr Apple Developer membership. Android ships via EAS (`.apk`/`.aab`). Revisit native iOS when there's demand or a need for native push.
