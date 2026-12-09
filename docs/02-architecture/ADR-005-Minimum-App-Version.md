# ADR-005: Minimum App Version and "Update required" (`QM-116`)

> **Status**: Accepted
> **Date**: 2026-12-09

---

## Context

Until now the API never learned which app version was calling, so a breaking API change silently broke old installs: they showed confusing errors instead of saying "update". [ADR-004](ADR-004-Over-The-Air-Updates.md) (QM-71) lets most installs take JavaScript fixes over the air, but not all of them:

- a phone on older native code never receives an update built for newer native code (fingerprint runtime);
- builds `0.8.0` and older have no `expo-updates` and send no version at all.

The owner needs one switch, changeable without a code deploy, that tells too-old phone apps to update. The web app is always current and must never be affected.

## Decision

1. **The phone app reports its version on every call.** The shared API client (`apps/mobile/src/api/client.ts`, through `withAppVersion` in `appVersion.ts`) adds `X-App-Version: <X.Y.Z>` and `X-App-Platform: android | ios` to every request. The web app sends neither header (and needs no CORS change).
2. **"Version" is the release the running JavaScript came from**: `Constants.expoConfig.version`, i.e. `app.json` `expo.version` of the embedded bundle or of the over-the-air update the phone is running. API compatibility is a property of the JavaScript that makes the calls, so a phone whose native code is current passes the minimum as soon as it takes the over-the-air update for that release, without a reinstall. A phone on older native code can't receive that update (ADR-004), keeps reporting its old version and is told to install a new build. The native build version (`Application.nativeApplicationVersion`) is not used.
3. **The API refuses too-old phone apps in one place**, the Next.js proxy (`apps/api/src/proxy.ts` → `lib/appVersion.ts`), before any route runs: `426 Upgrade Required`, body `{ error: { code: "APP_UPDATE_REQUIRED", message, details: { minVersion, updateUrl? } } }`, `Cache-Control: no-store`, and the link again in an `X-App-Update-Url` header when there is one. The settings are environment variables read on every request:
   - `MIN_APP_VERSION` (`X.Y.Z`): unset, blank or malformed (logged once) means the check is off.
   - `BLOCK_UNVERSIONED_APPS=true`: also refuse requests that report no version. Off by default, so apps from before QM-116 keep working until the owner decides otherwise.
   - `APP_UPDATE_URL`: where "Get the latest version" leads; defaults to `WEB_APP_URL`. Only `http(s)` links are passed on.
4. **What is never refused:**
   - Requests with an `Origin` header, i.e. browsers. The web app is always current, so it never sees the screen, whatever headers it sends.
   - `OPTIONS` preflights.
   - `/api/v1/health*` (the app's wake-up ping, Render's health check, uptime monitoring).
   - `POST /auth/refresh` and `/auth/logout`, so updating never costs the sign-in. Apps before QM-116 sign out on any refused refresh; this app now treats a `426` from refresh like a network failure and keeps the session anyway. These two routes must stay backward compatible.
5. **The app shows "Update required" from any request.** `withAppVersion` reports a `426` from any call to one store (`updateRequired`) before the caller gets the response. It decides from the status alone and takes the link from the `X-App-Update-Url` header; it never reads the body, because on the phone's fetch a read of a copy of the body can fail or never finish, which left the first `426`s after launch showing the screens' own errors (`QM-118`); the root layout covers every screen with `UpdateRequiredScreen` while it is set. The screens stay mounted underneath but hidden (`display: none`, no touches, and hidden from TalkBack, VoiceOver and browsers), so the screen is modal (`QM-119`); the helper is `updateRequiredModal.ts`. Nothing signs out or leaves a queue, and the response still reaches its caller so no screen needs a change. Repeated `426`s change nothing, so the screen can't loop; `426` isn't retried. **Try again** first asks the build's update channel for an over-the-air update and restarts on it if one downloads (the visitor asked, and the app is unusable as is), otherwise clears the screen and remounts the screens underneath (keyed on a counter in the store), so they load afresh instead of keeping the error the refused call left; the next call decides. The sign-in lives above them in `AuthProvider` and is kept. As a second guard, the web app ignores a `426` (the API never sends it to a browser).
6. **The version is used for this check only.** It is a client claim and trivially spoofed, so it never takes part in authentication, RBAC or rate limits, and it isn't stored. Spoofing it only lets an old app skip the "update" notice and fail the old way.

## Alternatives considered

- **Native build version** (`nativeApplicationVersion`). Would send phones that can update over the air to reinstall needlessly, and needs `expo-application` (a native module, so a new build). Rejected.
- **A version endpoint the app polls on launch.** Needs a second mechanism, misses a minimum raised while the app is open, and old apps still fail on the real calls. Rejected for the header + `426` on every call.
- **Minimum version in the database with an admin screen.** No owner UI exists for settings; an environment variable is the existing pattern (`CORS_ALLOWED_ORIGINS`, `WEB_APP_URL`) and is changed without a code deploy. Rejected as over-engineering for one value.
- **Blocking requests without a version by default.** Would cut off every install from before QM-116 the moment a minimum is set, showing them the old confusing errors. Rejected; it is the owner's explicit choice (`BLOCK_UNVERSIONED_APPS`).
- **`400` or `410` instead of `426`.** `426 Upgrade Required` is the closest standard status, and no route uses it, so it can't be confused with a validation error.

## Consequences

- The owner raises `MIN_APP_VERSION` only after the release it names is available to every channel's phones: published over the air (ADR-004, section 3b) and, if it has a native change, installable at `APP_UPDATE_URL`. Runbook: [Production-Deployment.md, section 3c](../03-devops/Production-Deployment.md).
- Apps from before QM-116 can't show the screen. With `BLOCK_UNVERSIONED_APPS=true` they get `426` with a readable message on every call except health, refresh and logout; screens that show the server's message say "This version of Queue Manager is no longer supported. Update the app to carry on.", others show their usual error. Refresh stays open, so their stored sign-in still works after the update. Installing the new build over the old one keeps the app's data (sign-in); uninstalling first loses it, and the visitor signs in again. Tickets live on the server and are never lost.
- With `BLOCK_UNVERSIONED_APPS=true`, scripts and `curl` without an `Origin` header are refused too (except health). Nothing in production calls the API that way today.
- No Play listing exists yet, so `APP_UPDATE_URL` defaults to the web app (`WEB_APP_URL`), where the visitor can carry on signed in while getting a new build. Set it to the Play listing once there is one.
