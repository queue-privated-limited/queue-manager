# ADR-002: Web Client via Expo for Web (`QM-26`)

> **Status**: Accepted
> **Date**: 2026-12-04
> **Extends**: [ADR-001 Tech Stack](Tech-Stack-ADR.md) (native Expo apps stay the primary client)

---

## Context

Queue Manager ships native Android (EAS `.apk`/`.aab`) and, later, iOS apps from `apps/mobile`. We also want a **browser client** for three reasons:
- **Front desks:** operators often work on shared desktop browsers.
- **Walk-in users:** they may not want to install an app.
- **iPhone users at $0:** iOS distribution needs a paid Apple Developer membership.

ADR-001 rejected a **PWA-only** client because it has no store presence and no reliable iOS push. This ADR doesn't reopen that decision. It adds web as an **additional** target from the same codebase.

The current mobile code is web-compatible as it stands:
- **No native-only modules:** dependencies are only `expo-router`, `expo-constants`, `expo-linking` and `expo-status-bar`.
- **Auth:** tokens are managed by the session manager; see [ADR-003](ADR-003-Persistent-Sessions.md) (originally in-memory only).
- **Browser-compatible live sync:** `useQueueLiveSync` uses `fetch` streaming with a polling fallback, and both work in browsers.

## Decision

1. **Expo for Web from `apps/mobile`.** Add `react-dom`, `react-native-web` and `@expo/metro-runtime`. Set `app.json` → `expo.web.output = "single"` (SPA) and build with `npx expo export -p web`. There's no separate web app or framework.
2. **Hosting: a Render Static Site (free)**, declared in `render.yaml` next to the API. Hosting rules:
   - SPA rewrite `/* → /index.html`.
   - Security headers: `X-Content-Type-Options`, `Referrer-Policy`, `Content-Security-Policy: frame-ancestors 'none'`.
   - `EXPO_PUBLIC_API_URL` is set at build time.
3. **CORS allowlist on the API.** A Next.js `proxy.ts` handles `/api/v1/*` (Next 16's replacement for `middleware.ts`):
   - It reads the comma-separated `CORS_ALLOWED_ORIGINS` env var. Matching origins get `Access-Control-Allow-Origin: <origin>` and `Vary: Origin`.
   - Allowed methods are `GET, POST, PATCH, DELETE, OPTIONS`. Allowed headers are `Authorization, Content-Type`.
   - It answers `OPTIONS` preflight with `204`.
   - **No wildcard and no cookies.** Auth stays as Bearer tokens, so `Allow-Credentials` isn't needed.
   - Requests without an `Origin` header (native apps, curl) are unaffected. CORS is a browser control, and server-side auth/RBAC remains the real enforcement.
4. **Token storage on web: memory only** (same as native today). *Superseded by [ADR-003](ADR-003-Persistent-Sessions.md) (`QM-60`): the refresh token now lives in the tab's `sessionStorage`, and sessions refresh automatically.* Tokens are never written to `localStorage` or `sessionStorage`, which limits what an XSS attack can steal. A page refresh returns the user to login. Persistent web sessions need a separate decision, such as an httpOnly refresh cookie, and are out of scope.
5. **Notifications on web:** no Web Push or PWA install in this epic. Web users still receive SMS/WhatsApp turn alerts.

## Alternatives Considered

| Option | Pros | Cons |
| :--- | :--- | :--- |
| **Separate Next.js web UI in `apps/api` or `apps/web`** | SSR, SEO, full web control | A second UI codebase to maintain solo, and screens and logic get duplicated |
| **PWA with service worker + Web Push** | Installable, push on Android/desktop | More surface area (offline cache invalidation, push keys) for little MVP value; iOS Web Push is limited |
| **Host on Vercel / Netlify / EAS Hosting** | Good static CDNs | Another vendor and dashboard; Render already hosts the API from the same Blueprint |
| **Expo for Web + Render Static Site (chosen)** | One codebase, one Blueprint, $0 | No SSR/SEO (not needed for an authenticated app); some RN primitives need web tweaks |

## Consequences

- **Positive:**
  - Browser access at $0 with no second UI codebase.
  - iPhone users are covered without an Apple Developer membership.
  - The web build in CI keeps screens cross-platform.
- **Negative:**
  - Web-specific layout and accessibility work (max-width container, keyboard focus).
  - The API now needs a per-environment CORS allowlist (`CORS_ALLOWED_ORIGINS`) maintained in `render.yaml` and `.env.example`.
  - ~~A page refresh logs web users out until persistent sessions are decided.~~ Resolved by ADR-003: a reload keeps the session.
- **New env vars:**
  - `CORS_ALLOWED_ORIGINS` on the API.
  - `EXPO_PUBLIC_API_URL` on the static-site build.

## Follow-up Decision (2026-12-04)

- **iPhone users use the web app.** There's no native iOS distribution for now, because App Store / TestFlight needs a paid Apple Developer membership. Android keeps native EAS builds. See [Backlog-and-Roadmap.md](../03-sdlc-and-jira/Backlog-and-Roadmap.md#platform-decisions).

## Implementation Stories

- `QM-27`: Enable Expo web build with a responsive, keyboard-accessible layout
- `QM-28`: Allow the web origin through an API CORS allowlist
- `QM-29`: Deploy the web app to a Render Static Site and smoke test
