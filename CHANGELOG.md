# Changelog

All notable changes to **Queue Manager (`QM`)** are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.3.0] - 2026-12-04

### Added
- **Web App (`QM-26`, [ADR-002](docs/02-architecture/ADR-002-Web-Client-Expo-Web.md))**: Queue Manager runs in the browser at https://queue-manager-web-q4co.onrender.com. iPhone users use the web app; there's no App Store build.
  - **Expo for Web build (`QM-27`)**: `npm run build:web -w @qm/mobile`, also run in CI. Content is capped at 720px and forms at 420px; every input is labelled; Enter submits each form, with a double-submit guard; radio and tab ARIA states are set; each page sets its own title; the live-sync Reconnecting banner appears only on web, never on native.
  - **API CORS allowlist (`QM-28`)**: the Next.js 16 `proxy.ts` reads `CORS_ALLOWED_ORIGINS`. It never accepts `*` or `null`, sends no credentials, and leaves native and curl requests untouched.
  - **Render Static Site (`QM-29`)**: `queue-manager-web` in `render.yaml` has an SPA rewrite and security headers (`nosniff`, `Referrer-Policy`, `frame-ancestors 'none'`, `X-Frame-Options`) plus long-lived caching for bundles. A web smoke-test section was added.

### Fixed
- **Login 500 on Render (`QM-24`)**: access tokens are now signed with `JWT_SECRET`, matching the deploy configs (`JWT_ACCESS_SECRET` was read before).
- **Self-registered users couldn't join a queue (`QM-30`)**: a phone number is now required at `USER` registration and collected on the register form.

### Changed
- **Production (`QM-24`, `QM-25`)**: Render now runs in Singapore, next to Neon. The migrate workflow requires `SEED_DEMO_PASSWORD` before seeding production. EAS builds point at the live API URL.
- **Dependencies**: `react` 19.3.0 to match Expo SDK 58 and `react-dom`.

## [0.2.0] - 2026-12-04

### Added
- **Containerization (`QM-21`)**: Multi-stage `node:26-alpine` Dockerfiles for `apps/api` and `apps/mobile`, `docker-compose.yml` (`postgres:17-alpine`, `migrate`, `api`, `mobile`), `.dockerignore`, and `.env.example`.
- **Release Pipeline (`QM-23`)**: Automated `.github/workflows/release.yml` to build & push `ghcr.io/queue-privated-limited/queue-manager-api` and attach `docker-compose.prod.yml`, `.env.example`, image digest, and `SHA256SUMS.txt` on `v*` tags.
- **Free-Tier Production Deployment (`QM-24`)**: Added `render.yaml` Blueprint (Render Free Tier), `.github/workflows/deploy-migrate.yml` (Neon PostgreSQL migrations + Render deploy hook), and `docs/03-devops/Production-Deployment.md`.
- **Mobile EAS Builds (`QM-25`)**: Added `apps/mobile/eas.json` (`development`, `preview` `.apk`, `production` `.aab`), `.easignore`, `app.json` bundle/package IDs, `.github/workflows/mobile-eas.yml`, and `docs/03-devops/Mobile-EAS-Releases.md`.

## [0.1.0] - 2026-12-04

### Added
- **Foundation & Monorepo (`QM-6`, `QM-7`, `QM-8`)**:
  - OPC Agentic Development Lifecycle (`.agents/skills/`), Docs-as-Code (`docs/`), and GitHub Actions CI (`verify`, `pr-check`, `CodeQL`).
  - TypeScript workspaces (`packages/shared`, `apps/api` Next.js App Router, `apps/mobile` Expo React Native) with PostgreSQL + Prisma 7 schema and migrations.
- **Auth, Onboarding & Location CRUD (`QM-9`, `QM-10`)**:
  - Role-based JWT access + rotating refresh tokens, password reset, and server-side RBAC (`USER`, `OPERATOR`, `SERVICE_PROVIDER`).
  - `SERVICE_PROVIDER` onboarding, `ServiceLocation` CRUD, and `OPERATOR` invite flow.
- **Core Queue Engine (`QM-11`, `QM-12`, `QM-13`)**:
  - Timezone-safe `queueDate` calculation and `SELECT ... FOR UPDATE` transactional token allocation.
  - `USER` queue join (with `idempotencyKey`), live position view, and cancellation (`QueueUserView`).
  - `OPERATOR` fast walk-in intake (`<20s`: `name`, `gender`, `age`, `phoneNumber`, `smsConsent`) and live queue list (`OperatorQueueView`).
  - `SERVICE_PROVIDER` desk actions (`call-next`, `IN_PROGRESS` / `COMPLETED` with notes / `NO_SHOW`) and operator-absent fallback.
- **Real-Time, Notifications & Insights (`QM-14`, `QM-15`, `QM-16`)**:
  - Per-location SSE stream (`GET /api/v1/queue/stream`) + mobile `useQueueLiveSync` hook with bounded polling fallback.
  - Turn-approaching Push, SMS, and WhatsApp notification dispatcher with `smsConsent` enforcement, `NotificationLog`, and `GET /api/v1/queue/[id]/notifications`.
  - `SERVICE_PROVIDER` `Insights` API (`GET /api/v1/insights`) and mobile `InsightsView` tab.
- **QA, Seed & Release (`QM-17`)**:
  - Multi-role E2E journey test suite (`apps/api/src/app/api/v1/e2e-flow.test.ts`).
  - Idempotent demo seed data (`apps/api/prisma/seed.ts`) and staging smoke-test checklist (`docs/05-qa/Staging-Smoke-Test-v0.1.0.md`).
