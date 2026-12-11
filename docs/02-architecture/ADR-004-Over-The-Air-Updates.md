# ADR-004: Over-the-Air Updates for Installed Apps (`QM-71`)

> **Status**: Accepted
> **Date**: 2026-12-09

---

## Context

An installed Android build could only change by reinstalling it. A JavaScript-only fix, which is most fixes, waited until every visitor and front desk downloaded a new APK or Play release, and a breaking API change left old installs behind. The 2026-12-05 adversarial review of the user flows raised this. Telling people their app is too old ("Update required") is a separate story, [QM-116](https://babe8901-jira.atlassian.net/browse/QM-116).

Constraints:
- Expo SDK 58 managed workflow, EAS free plan, Android first (no iOS build today), one person releasing.
- Production code ships only from release tags `vX.Y.Z` (QM-87), and every release bumps the app `version`.

## Decision

1. **`expo-updates` with EAS Update.** Every build fetches updates from this project's EAS Update URL only: `updates.url` in `apps/mobile/app.json` is `https://u.expo.dev/<extra.eas.projectId>`.
2. **Runtime version = fingerprint of the native code** (`runtimeVersion: { "policy": "fingerprint" }`). An update is published for one runtime version and is only offered to builds with the same one. The fingerprint is a hash of everything that ends up in the native app: native packages and their versions, config plugins, the native parts of `app.json` (icons, splash, permissions, package id). It ignores JavaScript and the app `version`, and `apps/mobile/fingerprint.config.js` also leaves out `package.json` scripts (they never reach a managed build; without the skip, editing `test` would cut installed phones off from updates). So:
   - a JavaScript-only patch release (`v0.8.1`) has the same runtime as the `v0.8.0` build on phones, and can be published to them from its tag;
   - any native change gets a new runtime by itself, so an update that needs it never reaches a build without it, with no rule to remember.
   `app.json` `version` stays the release version and the one place the app version is read from. For QM-116: on a phone that took an update, `Constants.expoConfig.version` reports the update's version (the JavaScript running), and the native build's version is `Application.nativeApplicationVersion`.
3. **One channel per EAS build profile, with the same name** (`eas.json` → `build.<profile>.channel`): `dev`, `preview`, `production`, and `development` for the dev client. A build only takes updates published to its channel, so a dev fix never reaches production phones. A unit test (`apps/mobile/scripts/updateTarget.test.mts`) fails if a profile's channel drifts from its name.
4. **Check on launch with a 3-second limit** (`checkAutomatically: "ON_LOAD"`, `fallbackToCacheTimeout: 3000`). On each cold start the app asks for a newer update on its channel and waits at most 3 seconds:
   - If the update downloads in time, the app starts on it.
   - Otherwise, or when the update service can't be reached, the app opens the version it already has, and an update that finishes downloading in the background is used from the next launch.
   - A phone therefore runs a published fix from its next launch on a good connection, and from the launch after that on a slow one.
   - Returning to the app from the background does not check; only a cold start does.
5. **Updates are published only by the Mobile EAS Update workflow** (`.github/workflows/mobile-eas-update.yml`), never from a laptop. It:
   - publishes `preview` and `production` only from a release tag `vX.Y.Z`, so phones on the production API only get released code; `dev` publishes only from `main` (QM-139);
   - holds `preview` and `production` publishes (both reach phones on the production API) for approval in the `production` GitHub environment, the same required reviewer as a production release, then publishes them in the `production-release` environment, which admits only version tags and holds the production Expo robot token (QM-139). `dev` publishes in the `dev` environment (`main` only) with a separate dev robot token;
   - typechecks and tests the app, then bundles Android with `EXPO_PUBLIC_API_URL` taken from the build profile that owns the channel (`eas update` does not read eas.json build-profile `env`, so a bundle built without it would call `localhost`), and refuses to publish if the bundle doesn't contain it;
   - uses a pinned `eas-cli` version and adds the ref and short sha to the update message, so every update on a channel can be traced to its code.
6. **Rollback** republishes the last good update group to the channel (`eas update:republish --group <id>`), or rolls back to the code inside the build (`eas update:roll-back-to-embedded`). These run from the owner's machine: they re-send code that was already published or built, nothing new. Phones pick a rollback up on their next launch, like any update. Independently, `expo-updates` falls back on the device to the previous update if a new one crashes right after launch.

## Alternatives considered

- **`appVersion` runtime policy** (runtime version = `app.json` `version`). Readable, but every release bumps the version, so a fix released as `v0.8.1` could never reach phones on `0.8.0`. The only way to reach them would be publishing from an untagged branch off `v0.8.0` that keeps the old version, which bypasses the tag-only, approved production path. It also needs a person to remember a version bump for every native change. Rejected.
- **A hand-kept `runtimeVersion` string**, bumped only on native changes. Works with tag releases, but a forgotten bump sends an update to a build that can't run it, which is the failure the fingerprint rules out.
- **`fallbackToCacheTimeout: 0`** (the default, never wait). Every fix would reach phones one launch later than the acceptance criteria ask. A longer wait (10 seconds or more) makes every launch on a bad connection look broken.
- **Checking in JavaScript after start-up and reloading.** Applies an update mid-session, possibly while a front desk is calling a patient. Not worth the risk for one launch's gain.
- **Code signing of updates (deferred).** `expo-updates` can require every update to be signed: the build embeds a certificate (`updates.codeSigningCertificate`) and refuses any update not signed with its private key, which only the update workflow would hold (as a `production` environment secret, passed with `eas update --private-key-path`). It protects against what the setup above can't: a leaked Expo token, a compromised Expo account, or a compromise on Expo's side could otherwise publish code that every phone on a channel runs. Deferred because EAS offers it only on the paid Production and Enterprise plans and this project is on the free plan. Adding it later needs a new build, since the certificate is native; phones on older builds keep accepting unsigned updates until they install the new build.

## Consequences

- **Who can ship code to phones.** Without code signing, anyone holding an Expo token with access to the `q-private-limited/queue-manager` project can publish to a channel, bypassing the workflow. Those tokens are the two robot tokens in GitHub environments (`EXPO_PRODUCTION_TOKEN` in `production-release`, `EXPO_DEV_TOKEN` in `dev`, QM-139) and the owner's Expo login: keep them as tightly held as the production deploy secrets, with 2FA on the Expo account. Expo can't limit a token to one project or channel; with the `production` and `preview` channels protected, only the production robot (Release Manager) and the owner can publish to them (Production-Deployment.md section 3b, "Expo tokens"). Updates still only come from this project's EAS URL over HTTPS and only for a matching channel and runtime.
- **Fingerprint must match between build and publish.** EAS Build and the workflow both install from `package-lock.json`, so they compute the same fingerprint. If they ever differ, the update simply reaches nobody (the run summary shows its runtime; compare it with the build's on expo.dev). It never reaches the wrong build.
- **Builds made before this change** (`0.8.0` and older) have no `expo-updates` and need one reinstall; every build after it can take updates.
- **A native change strands older builds.** After a release with a native change, phones on older builds get no more updates until they install a new build (QM-116 tells them).
- **API compatibility.** An update talks to the API its channel's build talks to. Production updates come from release tags, whose API is released by the same tag first.
- **Web is unaffected.** `expo-updates` does nothing on web; the web app keeps deploying through Render.
- **First launch after an update is published** may wait up to 3 seconds on a slow connection.
