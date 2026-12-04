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

## 4-Sprint Roadmap

### Sprint 1 — Foundation & Auth/DB Core *(Active)*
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

### Sprint 6 — Post-Launch Polish *(Active)*
- **`QM-31`**: Profile tab: account details and self-service phone update *(Done)*
- **`QM-32`** *(bug)*: Operator queue shows the empty state while loading or after a failed refresh
- **`QM-33`**: Validate phone numbers as E.164 across registration, profile, walk-in and queue join

---

## Platform Decisions

- **iPhone users use the web app (2026-12-04).** There's no App Store / TestFlight build for now, which avoids the $99/yr Apple Developer membership. Android ships via EAS (`.apk`/`.aab`). Revisit native iOS when there's demand or a need for native push.
