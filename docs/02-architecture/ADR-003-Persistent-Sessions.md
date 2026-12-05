# ADR-003: Persistent Sessions with Refresh (`QM-60`)

> **Status**: Accepted
> **Date**: 2026-12-05
> **Supersedes**: [ADR-002](ADR-002-Web-Client-Expo-Web.md) decision 4, "Token storage on web: memory only"

---

## Context

Access tokens last 15 minutes. The app kept both tokens only in React state and never called `/auth/refresh`, so:
- A front desk stopped working 15 minutes after sign-in. Every call returned 401, and the desk showed stale data as current.
- A visitor's position froze partway through a normal wait.
- Any web reload, or the OS closing the native app, signed the user out.

The 2026-12-05 adversarial review rated this P0. The API side was already sound: refresh tokens rotate, and presenting one twice revokes every session for that user.

## Decision

1. **One session manager** (`apps/mobile/src/auth/session.ts`). Every authenticated call goes through `authFetch`:
   - It adds the access token.
   - On a 401 it refreshes once and retries.
   - Refreshes are **single-flight**: concurrent 401s share one refresh. Reuse detection would otherwise revoke every session.
   - A rejected refresh (4xx) signs the user out with "Your session ended".
   - A network failure, 429 or 5xx keeps the session, so a cold start or a bad signal doesn't sign anyone out.
2. **What is stored:** the refresh token and the user profile. The access token stays in memory.
   - **Native:** the OS keychain or keystore via `expo-secure-store`. The session survives app restarts.
   - **Web:** this tab's `sessionStorage`. A reload keeps the session; closing the tab ends it; other tabs don't share it.
3. **Launch:** the app restores a stored session with one refresh before showing the home screen.

## Alternatives considered

- **httpOnly refresh cookie (web).** Rejected for now. The web app and the API are different sites (`*.onrender.com` is on the Public Suffix List), so the cookie would be third-party. Safari and other browsers block those, which would silently break sessions. Revisit once the web app and API share a custom domain; then a `SameSite=Strict` cookie works.
- **`localStorage`.** Rejected. It would persist across tabs and browser restarts on shared front-desk computers.
- **Memory only (status quo).** Rejected. Breaks a clinic day (see Context).

## Consequences

- **XSS exposure:** script injection on the web app could read the refresh token from `sessionStorage`. Mitigations:
  - rotation plus reuse detection, so a stolen token used alongside the real client revokes all sessions;
  - no third-party scripts;
  - React's escaping of rendered text.
  - [QM-78](https://babe8901-jira.atlassian.net/browse/QM-78) (CSP) moves up in priority.
- **Duplicated browser tabs** copy `sessionStorage`. If both copies refresh, reuse detection signs both out, and the user simply signs in again. This is acceptable and safe.
- **Revocation timing:** access tokens can still be used for up to 15 minutes after a password reset or account deletion (unchanged).
- **Stale refreshes:** every sign-in and sign-out starts a new generation, and a refresh that finishes in an older one is ignored. It can't undo a sign-out or replace a newer sign-in.
- **Lost refresh responses:** if a refresh gets a 200 but the body can't be read, the old token is already spent, so the app signs out cleanly rather than keeping it (keeping it would trip reuse detection later). If saving the new token fails, the stored token is removed and the session continues in memory. A short server-side grace window for the previous token would remove the remaining edge; not done.
- **Cold or unreachable API at launch:** the stored user is shown at once, and the first API call refreshes. Callers stop *waiting* for a refresh after 15 seconds, but the request itself is never aborted. The server may still rotate the token (e.g. after a Render cold start), and a client that gave up would keep the spent token. The slow refresh stays the one in flight and is applied when it lands.
- **Server-side logout (`QM-82`):** signing out clears the device first (instant, works offline), then calls `POST /auth/logout` to revoke the refresh token on the server, so a copy stops working too. The call is best effort: if it fails (network error, 429 or 5xx), the token expires on its own. If a refresh is in flight at sign-out, the app waits for it instead of posting the token being rotated, which the server would treat as reuse and use to revoke every session. A refresh that lands after sign-out revokes the token it was just given. Access tokens still last up to 15 minutes.
- **iOS keychain survives reinstall** (no iOS build today): a reinstalled iOS app would resume the previous session. Add a first-run wipe before shipping iOS.
