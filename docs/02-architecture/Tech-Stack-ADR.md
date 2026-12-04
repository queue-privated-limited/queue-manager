# ADR-001: Tech Stack Decision for Queue Manager (`QM`)

> **Status**: Accepted  
> **Date**: 2026-12-04  
> **Context**: Building Queue Manager from scratch as a startup targeting mobile-first users (similar to Ola, Rapido, UTS, IRCTC) with 3 user roles (`USER`, `OPERATOR`, `SERVICE_PROVIDER`), real-time queue position tracking, and Push/SMS/WhatsApp notifications.

---

## Decision

Adopt a **single-language TypeScript monorepo** combining a native cross-platform mobile app with a TypeScript API backend:

| Layer | Choice | Rationale |
| :--- | :--- | :--- |
| **Mobile App** | **Expo (React Native, TypeScript)** (`apps/mobile`) | Native iOS & Android app in TypeScript; App Store / Play Store distribution, native push notifications, Expo Router. |
| **Backend API** | **Next.js App Router API (`/api/v1/*`)** (`apps/api`) | Type-safe REST API + optional web admin/dashboard later; clean `/api/v1/*` boundary. |
| **Shared Contracts** | **Workspace Package (`packages/shared`)** | Shared Zod validation schemas, TypeScript DTOs, and queue/RBAC constants between mobile and API. |
| **Database & ORM** | **PostgreSQL + Prisma ORM** | Relational integrity, multi-tenancy (`Organization`), type-safe migrations (`QM-8`), and transactional `tokenNumber` assignment. |
| **Auth & RBAC** | **JWT / Bearer Token Auth** (Access + Rotating Refresh) | Stateless mobile-friendly auth (`QM-9`) with `RefreshToken` rotation/revocation and server-side RBAC + tenant guards. |
| **Real-Time Updates** | **Server-Sent Events (SSE) + Smart Polling Fallback** | Live queue position updates (`QM-14`); host `apps/api` on a long-lived Node runtime (e.g., Railway/Fly) for SSE, or use smart polling on serverless (Vercel). |
| **Notifications** | **Pluggable Notification Service** (Expo Push + Twilio/Gupshup/MSG91) | Mockable `NotificationProvider` adapter for Push, SMS, and WhatsApp (`QM-15`), backed by `NotificationLog`. |
| **Testing & CI** | **Vitest** (API/shared unit & integration) + **RNTL / Maestro** (mobile) | Fast local & CI feedback (`QM-7`, `QM-17`). |
| **Hosting & CI** | **GitHub Actions + Railway/Vercel + EAS Build (Expo)** | Automated CI (`verify` job) + managed cloud & mobile builds. |

---

## Alternatives Considered

1. **Next.js Mobile-First Web / PWA Only**:
   - *Pros*: Single deployment, no App Store review.
   - *Cons*: No Play Store / App Store presence or reliable iOS native push notifications.
2. **Flutter + Separate Node/FastAPI Backend**:
   - *Pros*: Great native UI.
   - *Cons*: Requires maintaining two languages (Dart + JS/Python) as an early-stage startup.

---

## Consequences

- **Positive**: Native mobile app experience across iOS & Android while keeping 100% of the codebase in TypeScript with shared Zod schemas.
- **Negative**: Requires managing mobile builds/releases via Expo EAS alongside backend API deployments.
