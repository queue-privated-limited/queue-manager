# ADR-004: Over-the-Air Updates for Installed Apps (`QM-71`)

> **Status**: Accepted
> **Date**: 2026-12-09

---

## Context

An installed Android build could only change by reinstalling it. A JavaScript-only fix, which is most fixes, waited until every visitor and front desk downloaded a new APK or Play release, and a breaking API change left old installs behind. The 2026-12-05 adversarial review of the user flows raised this. Telling people their app is too old ("Update required") is a separate story, [QM-116](https://babe8901-jira.atlassian.net/browse/QM-116).

Constraints: Expo SDK 58 managed workflow, EAS free plan, Android first (no iOS build today), one person releasing.

## Decision

1. **`expo-updates` with EAS Update.** Every build fetches updates from this project's EAS Update URL only: `updates.url` in `apps/mobile/app.json` is `https://u.expo.dev/<extra.eas.projectId>`.
2. **Runtime version = app version** (`runtimeVersion: { "policy": "appVersion" }`). An update is published for one runtime version and is only offered to builds with the same one, so an install of `0.8.0` never receives an update made for `0.9.0`. Any native change (a new or upgraded native module, an Expo SDK upgrade, plugins, permissions, icons, splash, package id) must bump `version` in the same change, so it gets a new runtime version and only reaches phones through a new build. `app.json` `version` stays the single place the app version is read from (QM-116 can compare against it).
3. **One channel per EAS build profile, with the same name** (`eas.json` → `build.<profile>.channel`): `dev`, `preview`, `production`, and `development` for the dev client. A build only takes updates published to its channel, so a dev fix never reaches production phones. A unit test (`apps/mobile/scripts/updateTarget.test.mts`) fails if a profile's channel drifts from its name.
4. **Check on launch with a 3-second limit** (`checkAutomatically: "ON_LOAD"`, `fallbackToCacheTimeout: 3000`). On each cold start the app asks for a newer update on its channel and waits at most 3 seconds:
   - If the update downloads in time, the app starts on it.
   - Otherwise, or when the update service can't be reached, the app opens the version it already has, and an update that finishes downloading in the background is used from the next launch.
   - A phone therefore runs a published fix from its next launch on a good connection, and from the launch after that on a slow one.
   - Returning to the app from the background does not check; only a cold start does.
5. **Updates are published only by the Mobile EAS Update workflow** (`.github/workflows/mobile-eas-update.yml`), never from a laptop. It:
   - bundles the code of the ref it runs from, for Android;
   - takes `EXPO_PUBLIC_API_URL` from the build profile that owns the channel (`eas update` does not read eas.json build-profile `env`, so a bundle built without it would call `localhost`) and refuses to publish if the bundle doesn't contain it;
   - publishes with the repository's `EXPO_TOKEN`, and adds the commit's short sha to the update message so every update on a channel can be traced to its code.
6. **Rollback** republishes the last good update group to the channel (`eas update:republish --group <id>`), or rolls back to the code inside the build (`eas update:roll-back-to-embedded`). Phones pick a rollback up on their next launch, like any update. Independently, `expo-updates` falls back on the device to the previous update if a new one crashes before its first screen renders.

## Alternatives considered

- **`fingerprint` runtime policy.** Rejected for now. It derives the runtime version from the native project automatically, which is safer against a forgotten bump, but the runtime version is an opaque hash that can't be read as a release, and a check like QM-116 then needs a second version number. `appVersion` keeps one number, at the cost of the rule in decision 2.
- **`fallbackToCacheTimeout: 0`** (the default, never wait). Every fix would reach phones one launch later than the acceptance criteria ask. A longer wait (10 seconds or more) makes every launch on a bad connection look broken.
- **Checking in JavaScript after start-up and reloading.** Applies an update mid-session, possibly while a front desk is calling a patient. Not worth the risk for one launch's gain.
- **Code signing of updates.** `expo-updates` can require every update to be signed with a key only the release process holds. EAS offers it only on the paid Production and Enterprise plans, and this project is on the free plan. Revisit if the plan changes: add `updates.codeSigningCertificate` and keep the private key in a GitHub secret used only by the update workflow.

## Consequences

- **Who can ship code to phones.** Without code signing, anyone holding an Expo token with access to the `q-private-limited/queue-manager` project can publish to a channel. That token is the `EXPO_TOKEN` repository secret plus the owner's Expo login. Keep both as tightly held as the production deploy secrets, and use 2FA on the Expo account. Updates still only come from this project's EAS URL over HTTPS and only for a matching channel and runtime version.
- **Builds made before this change** (`0.8.0` and older) have no `expo-updates` and need one reinstall; every build after it can take updates.
- **Publishing for the installed version.** An update only reaches builds whose app version equals the `version` in the ref it was built from. Once `main` has moved to the next version, a fix for phones still on the released version is published from the release tag, or a branch off it with the fix (see Production-Deployment.md).
- **API compatibility.** An update talks to the API its channel's build talks to. A production update that needs a newer API must wait until that API is released.
- **Web is unaffected.** `expo-updates` does nothing on web; the web app keeps deploying through Render.
- **First launch after install** may wait up to 3 seconds if an update is available and the connection is slow.
