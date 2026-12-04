# Changelog

All notable changes to **Queue Manager (`QM`)** are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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
