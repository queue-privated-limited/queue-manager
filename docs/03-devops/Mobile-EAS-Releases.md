# Mobile Releases with Expo EAS (Free Tier)

Queue Manager (`apps/mobile`) uses **Expo Application Services (EAS)** Free Tier (30 free cloud builds/month) to produce installable Android `.apk` previews and store-ready `.aab`/iOS archives.

## 1. One-Time Linking (Account Owner)
```bash
cd apps/mobile
npx --yes eas-cli@latest login --browser
npx --yes eas-cli@latest init
```
This links the project to your Expo account and adds `extra.eas.projectId` in [app.json](../../apps/mobile/app.json).

## 2. Configure Production API URL
Update `env.EXPO_PUBLIC_API_URL` in [eas.json](../../apps/mobile/eas.json) (or via `eas env:create`) to point to your live Render URL (`https://<your-render-service>.onrender.com/api/v1`).

## 3. Build an Installable Android Preview `.apk`
From CLI:
```bash
cd apps/mobile
npx --yes eas-cli@latest build --platform android --profile preview
```
Or from GitHub Actions: trigger **Actions → Mobile EAS Build** (profiles `dev`, `preview`, `production`): `dev` from `main`, `preview` and `production` from a release tag `vX.Y.Z` ("Use workflow from"). Each reads its Expo robot token from its GitHub environment, `EXPO_DEV_TOKEN` in `dev` or `EXPO_PRODUCTION_TOKEN` in `production-release` (QM-139, Production-Deployment.md section 3b, "Expo tokens"). The workflow queues the build with `--no-wait` and finishes in about a minute. The Expo build link is printed in the job log and the run summary. Free-tier builds can wait in Expo's queue for a long time, so follow progress on expo.dev.


## Google Play Submission (`QM-46`)

The `production` profile builds an `.aab`. With the **submit** input of **Actions → Mobile EAS Build** set to `true`, the workflow passes `--auto-submit`. EAS then uploads the `.aab` to the Play **internal** track as a **draft**, using `eas.json` → `submit.production` and the Google service-account key stored in EAS credentials. Setup steps, the manual first upload and the closed-test rule are in [Play-Store-Listing.md](Play-Store-Listing.md).

## Over-the-Air Updates (`QM-71`)

Every build is tied to the EAS channel named after its profile and takes JavaScript-only updates built for the same native code on launch. Publish them with **Actions → Mobile EAS Update**. When a change ships over the air and when it needs a new build, and how to roll back: [Production-Deployment.md, section 3b](Production-Deployment.md#3b-over-the-air-updates-for-android-qm-71). Policy: [ADR-004](../02-architecture/ADR-004-Over-The-Air-Updates.md).
