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

### Sprint 3 — Real-Time, Notifications & Insights *(`QM-4`, `QM-5`)*
- **`QM-14`**: Implement live queue position updates via SSE and polling
- **`QM-15`**: Implement Push, SMS, and WhatsApp turn-approaching notifications
- **`QM-16`**: Build service provider `Insights` tab and event tracking

### Sprint 4 — QA, Hardening & `v0.1.0` Release *(`QM-5`)*
- **`QM-17`**: Add E2E test suite (RNTL/Maestro + Vitest), demo seed data, staging smoke test, and `v0.1.0` release

### Web App — Epic `QM-26` *(Proposed, pending ADR-002 approval)*
- **`QM-27`**: Enable Expo web build with responsive, keyboard-accessible layout *(M)*
- **`QM-28`**: Allow the web origin through an API CORS allowlist *(S)*
- **`QM-29`**: Deploy the web app to Render Static Site and smoke test *(S, depends on `QM-27`, `QM-28`)*

Refs: [ADR-002](../02-architecture/ADR-002-Web-Client-Expo-Web.md), [Web UX Spec](../01-product/Web-UX-Spec.md)
