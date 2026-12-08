# Production Deployment Guide ($0/mo Free Tier)

Queue Manager (`apps/api`) deploys to **Render Free Tier** (Docker runtime, supporting long-lived HTTP & SSE `/api/v1/queue/stream`) backed by **Neon Free Tier PostgreSQL**.

## Environments (`QM-84`)

| | Production | Development |
| --- | --- | --- |
| API | `https://queue-manager-api-q4co.onrender.com/api/v1` | `https://api.dev.shubham-yadav.in/api/v1` |
| Web app | `https://queue-manager-web-q4co.onrender.com` | `https://app.dev.shubham-yadav.in` |
| Render | Production workspace, Blueprint `render.yaml` | Separate dev workspace, Blueprint `render.dev.yaml` |
| Database | Neon production database | A separate Neon database holding only the dev seed (Goregaon East clinics, QM-85). Never a copy of production. |
| Messaging | Twilio, push and Resend configured | Email only, through its own send-only Resend key (`RESEND_API_KEY`, `EMAIL_FROM` on the dev API): password resets and operator invites go to whatever address is entered. Dev never sends SMS, WhatsApp or push |
| Android build | EAS `production` (AAB) or `preview` (APK) | EAS `dev` (APK) |
| Deploys | Only when a version tag `vX.Y.Z` is pushed (QM-87): migrate, then deploy the API and the web app at the tagged commit | On every merge to `main` that can change the API: migrate, seed, deploy, wait for `/health` and `/health/ready`. The dev web app deploys on every commit |

Use development for end-to-end and device testing, with the dev demo accounts: the visitor `visitor@queue-manager-dev.example`, and for each seeded clinic `owner@<slug>.example` and `desk@<slug>.example` (see section 3, QM-85). Their password is the `DEV_SEED_DEMO_PASSWORD` secret.

**Why a separate Render workspace:** Render's 750 free instance-hours a month are pooled per workspace. If production is kept awake all month (the 5-minute uptime check), it uses about 730 of them. About 20 hours of dev use in the same workspace would then exhaust the pool, and Render suspends every free service until the month resets, production included. The dev workspace has its own pool. The dev API sleeps when idle, so its first request after a quiet period takes about 30-60 seconds.

The `dev` and `preview` APKs share the app id `com.queuemanager.app`, so installing one replaces the other on a phone.

### One-time setup (owner)
0. **Render:** create a second workspace for dev (free). In it, create a Blueprint from this repo with the path `render.dev.yaml`.
1. **Neon:** create a database for dev, either a new database in the same project or a new project. Don't branch from production, because a branch copies its data. Paste its pooled connection string into Render as `queue-manager-api-dev` → `DATABASE_URL`, and into GitHub as the Actions secret `DEV_DATABASE_URL`.
2. **GitHub secrets:**
   - `RENDER_DEV_DEPLOY_HOOK_URL`: from `queue-manager-api-dev` → Settings → Deploy Hook.
   - `DEV_SEED_DEMO_PASSWORD`: the demo accounts' password in dev.
   - `RENDER_WEB_DEPLOY_HOOK_URL` (production, QM-87): from `queue-manager-web` → Settings → Deploy Hook. Tag releases fail their preflight until it is set.
3. **DNS:** CNAMEs at GoDaddy for `api.dev` and `app.dev` → the Render hostnames of the two dev services. Render then issues TLS certificates.

## 1. Provision Neon PostgreSQL (Free)
1. Create a free project at [neon.tech](https://neon.tech) (no credit card required) in **AWS Asia Pacific (Singapore)** (`aws-ap-southeast-1`), matching `region: singapore` in [render.yaml](../../render.yaml).
2. Copy the PostgreSQL connection string (`postgresql://...?sslmode=require`).

## 2. Deploy `apps/api` to Render (Free)
1. In [Render](https://render.com), click **New + → Blueprint** and connect `queue-privated-limited/queue-manager`.
2. Render automatically reads [render.yaml](../../render.yaml) (`plan: free`, `apps/api/Dockerfile`, health check `/api/v1/health`).
3. Set `DATABASE_URL` in Render's Blueprint prompt (auto-generated `JWT_SECRET` and `JWT_REFRESH_SECRET` are created automatically).
4. Set `CORS_ALLOWED_ORIGINS` to the comma-separated browser origins allowed to call the API (the web app's URL, e.g. `https://<web-service>.onrender.com`). Never use `*`. Requests without an `Origin` header (native apps, curl) are unaffected. See [ADR-002](../02-architecture/ADR-002-Web-Client-Expo-Web.md).

## 2b. Deploy the Web App to Render (Free Static Site)
The same Blueprint ([render.yaml](../../render.yaml)) defines `queue-manager-web`, a free **Static Site** built from `apps/mobile` with Expo for Web ([ADR-002](../02-architecture/ADR-002-Web-Client-Expo-Web.md)):
1. Render builds `@qm/shared`, then runs `npm run build:web --workspace=@qm/mobile` with `EXPO_PUBLIC_API_URL` pointing at the API, and serves `apps/mobile/dist`.
2. A `/* → /index.html` rewrite makes deep links like `/login` work, and the security headers below apply to every path.
3. The site's URL (`https://queue-manager-web-q4co.onrender.com`; Render adds a random suffix) is set in the API's `CORS_ALLOWED_ORIGINS` in `render.yaml`; browsers on any other origin can't call the API.

### Web app security headers (`QM-78`)

Both Blueprints ([render.yaml](../../render.yaml) for production, [render.dev.yaml](../../render.dev.yaml) for dev) send the same headers on every path. The only difference is the API origin in `connect-src` (dev also sends `X-Robots-Tag: noindex`).

| Header | Value |
| :--- | :--- |
| `Content-Security-Policy` | `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src <API origin>; base-uri 'none'; form-action 'self'; frame-ancestors 'none'` |
| `Strict-Transport-Security` | `max-age=31536000; includeSubDomains` |
| `X-Content-Type-Options` | `nosniff` |
| `Referrer-Policy` | `strict-origin-when-cross-origin` |
| `X-Frame-Options` | `DENY` |

`<API origin>` is `https://queue-manager-api-q4co.onrender.com` in production and `https://api.dev.shubham-yadav.in` in dev.

What each part of the policy is for:

| Directive | Why |
| :--- | :--- |
| `default-src 'none'` | Anything not listed below is blocked (frames, plugins, media, workers from other origins, web manifests). |
| `script-src 'self'` | Only the site's own bundles under `/_expo/static/js/` run. No inline scripts and no `eval`. |
| `style-src 'self' 'unsafe-inline'` | react-native-web and expo-font create `<style>` elements at runtime, and the Expo page template has an inline reset style. Their content changes with the build, so hashes are not practical. |
| `img-src 'self' data:` | The site's own icons, plus `data:` images that react-native-web embeds. |
| `font-src 'self'` | The brand fonts are bundled under `/assets/`. Nothing is fetched from a font CDN. |
| `connect-src <API origin>` | The app only calls its own environment's API (including the live queue stream). |
| `base-uri 'none'`, `form-action 'self'` | An injected `<base>` or `<form>` can't redirect links or submissions elsewhere. |
| `frame-ancestors 'none'` | The app can't be framed by another site (with `X-Frame-Options: DENY` for older browsers). |

HSTS has no `preload`: that is a long-lived commitment for a whole registered domain. Render's edge already adds its own HSTS header on `*.onrender.com`.

**Known remainder:** Zod (in `@qm/shared`) tests once per page load whether it may compile parsers with `new Function("")`. The policy blocks it and Zod falls back to its normal parser, so nothing breaks and the browser console stays clean, but the page fires one `securitypolicyviolation` event (`script-src`, `eval`). Calling `z.config({ jitless: true })` at web startup removes it. Do **not** add `'unsafe-eval'`.

**Before changing the policy, or adding anything the browser loads from a new origin** (an error tracker, analytics, a font or image CDN, a second API host), check it against the real build, because Render applies Blueprint header changes on merge to `main`:

1. Build the web app: `EXPO_PUBLIC_API_URL=<api>/api/v1 npm run build:web --workspace=@qm/mobile`.
2. Serve `apps/mobile/dist` locally with the exact header values (any static server with an `index.html` fallback) and open `/`, `/login`, `/register`, `/forgot-password`, `/reset-password`, `/privacy`, `/delete-account`, then sign in as a visitor, an operator and a provider.
3. The browser console must show no `Content Security Policy` errors, the brand fonts must load, and API calls must succeed.

After a deploy, confirm with `curl -sI https://queue-manager-web-q4co.onrender.com/ | grep -i -E "content-security|strict-transport"`.

## 3. Migrations & Deploys (`QM-61`, `QM-87`)

Nothing auto-deploys to production (`autoDeployTrigger: "off"` for both the API and the web app in `render.yaml`). **Actions → Migrate & Deploy (dev on merge, production on tag)** (`.github/workflows/deploy-migrate.yml`) does all of it:

- **A merge to `main`** that can change the API image or schema (`apps/api`, `packages/shared`, `package.json`, `package-lock.json`, `tsconfig.base.json`, `.dockerignore`, `render.yaml`, `render.dev.yaml`, or the workflow itself) migrates, seeds and deploys **dev**, then waits until dev serves the commit with its database ready. Production is not touched.
- **A version tag** (`vX.Y.Z`) releases that commit to **production**. The job does five things:

1. **Preflight.** Checks the `DATABASE_URL`, `RENDER_DEPLOY_HOOK_URL` and `RENDER_WEB_DEPLOY_HOOK_URL` secrets *before* touching the database. The tag must be a `vX.Y.Z` tag on a commit on `main`, and it must not be older than what production already runs (no rollback by tag). If production cannot report its version, the release stops; when production is down, start the workflow manually from the tag with `production_down` ticked.
2. **Dev check.** Waits up to 30 minutes until dev is healthy on a commit that covers the release: the tagged commit itself, a later one, or an earlier one when nothing since then changed the API. A release whose API changes were never deployed to dev does not reach production. The check covers the dev API; the dev web app deploys on its own on every commit.
3. **Migrate.** Runs `prisma migrate deploy` against Neon.
4. **Deploy the API.** Calls the Render deploy hook with `&ref=<that commit>` and polls `/api/v1/health` until it reports that commit (from Render's `RENDER_GIT_COMMIT`).
5. **Deploy the web app.** Only after the API is serving the release, calls the web app's deploy hook with the same commit and polls `/version.json` (written by the web build) until it reports it.

If a build or health check fails, that step turns the run red within 30 minutes (20 for the web app) instead of passing silently. Each environment deploys one run at a time, and none is cancelled mid-migration.

**Releasing.** Test the sprint's work on dev (web at `app.dev.shubham-yadav.in`, phone with the EAS `dev` APK). Merge the release-prep PR (version bump and changelog), then push the tag: `git tag vX.Y.Z <commit on main> && git push origin vX.Y.Z`. The tag also starts the Release workflow, which publishes the Docker image and the GitHub release.

**Urgent fixes.** Merge the fix to `main`, confirm it on dev, and push a patch tag (`vX.Y.(Z+1)`). That releases everything on `main` up to the tag, so keep `main` releasable; if it isn't, revert the unfinished work first.

**What still applies at merge time.** Render syncs `render.yaml` from `main` when it changes. Settings that take effect without a deploy (response headers, redirect rules, environment variable values) reach production when the change merges, not when a tag is pushed. Treat a `render.yaml` change as a production change and review it that way.

**Migration rule (expand, then contract).** The previous API version keeps serving between the migration and the deploy, so every migration must work with both versions:
- Add columns as nullable or with a default; add tables freely.
- Never rename or drop a column the live code reads in the same release. First ship the code that stops using it, and wait for that run to finish green (deployed and serving). Only then drop the column in a later migration.

**Operating notes:**
- Don't roll back by pushing or re-running an older tag: the preflight refuses a tag older than what production runs. Roll back by reverting on `main` and tagging a patch release, or use Render's rollback when it's safe for the current schema.
- A red run *after* the migrate step means the schema is ahead of the code. Fix forward quickly: the old code is still serving against the new schema, which is fine only if the migration was backward-compatible.
- After changing `render.yaml`, confirm in the Render dashboard that Auto-Deploy is **Off** for both the production API and the production web app (Blueprint sync).

Dev is seeded on every run with `db:seed:dev` (it needs the `DEV_SEED_DEMO_PASSWORD` secret each time): the clinics, dental clinics and small hospitals of Goregaon East from OpenStreetMap, each with a demo owner and front-desk account (`owner@<slug>.example`, `desk@<slug>.example`), plus one demo visitor (`visitor@queue-manager-dev.example`). The list is in `apps/api/src/lib/dev/devClinics.ts` (QM-85). Every listing's address says it is a test listing. That script refuses to run without `SEED_DEV_DATA=true`, which only the dev job sets, so production never gets this data, and dev does not get the production demo clinic; the `seed` input only adds a **production** seed. To re-run a release, or to seed production demo data (`seed: true`, needs `SEED_DEMO_PASSWORD`), start the workflow manually from the Actions tab and choose the version **tag** as the ref. A manual run from `main` only redeploys dev. To run migrations locally:

```bash
DATABASE_URL="postgresql://..." npm run db:deploy --workspace=@qm/api
DATABASE_URL="postgresql://..." SEED_DEMO_PASSWORD="<random-strong-password>" npm run db:seed --workspace=@qm/api
```
> The repo is public, so never seed production with the default `SEED_DEMO_PASSWORD` (`DemoPass123!`): it would expose working demo `OPERATOR` / `SERVICE_PROVIDER` logins.

## 4. Verify Live Deployment
```bash
curl -sf https://queue-manager-api-q4co.onrender.com/api/v1/health  # live service (Blueprint adds a random suffix)
```
Then execute the multi-role smoke checks in [Staging-Smoke-Test-v0.1.0.md](../05-qa/Staging-Smoke-Test-v0.1.0.md).

## Monitoring and error tracking (`QM-66`)

**Health endpoints**
- `GET /api/v1/health` is liveness. It never touches the database. Render's health check and the deploy workflow use it. It deliberately ignores the database: Neon's free compute sleeps when idle and takes a few seconds to wake, which must not fail a deploy or restart a healthy API.
- `GET /api/v1/health/ready` is readiness. It runs `SELECT 1` within 8 seconds (enough for a Neon cold start; database connections also give up after 10 seconds) and returns `503 { "status": "unavailable", "db": "unreachable" }` otherwise. The cause goes to Render logs, never into the response.

**Uptime alerts (UptimeRobot, free)**, with email alerts to the founder's address:

| Monitor | URL | Interval | Why |
| --- | --- | --- | --- |
| API up | `https://queue-manager-api-q4co.onrender.com/api/v1/health` | 5 min | Alerts when the API is down. Also keeps the free Render instance from sleeping (one service running all month fits Render's 750 free hours). |
| Database reachable | `https://queue-manager-api-q4co.onrender.com/api/v1/health/ready` | 60 min | Alerts when Neon is down or misconfigured. Hourly, so the checks don't keep Neon's free compute awake; each check therefore wakes Neon, which is why the timeout is 8 seconds. One slow wake can still send a false alert, so check whether the next hour's check recovers. |

**Error tracking (Sentry, free Developer plan)**
- Set `SENTRY_DSN` on the Render API service. Leave it unset to send nothing.
- To prove errors arrive after a deploy, set `SENTRY_TEST_TOKEN` on the service to a random value of at least 32 characters (shorter counts as not set; `openssl rand -hex 24` gives one) and call `curl -X POST -H "x-sentry-test-token: <value>" <api>/api/v1/health/error-test`. It answers 500 and an issue titled `Sentry test error <time>` appears in Sentry within about a minute. Without the setting, or with a wrong value, the route answers 404. Remove the setting once the check is done: anyone holding the value could use up the Sentry plan's monthly error quota by calling the route in a loop. The header is never sent to Sentry (see below).
- What is reported: unhandled errors in route handlers, through Next.js `onRequestError`, tagged with the deployed commit as the release.
- What is never reported:
  - request bodies, headers, cookies, query strings (also stripped from the Next.js request-path context) and `extra` data; only method and path are kept;
  - users and breadcrumbs;
  - emails and phone numbers (9 or more digits) in error text and log messages, which are redacted (`apps/api/src/lib/observability/sentry.ts`).
  - the queries quoted in Prisma errors, which can contain free text such as a patient's name. Only the first line (the operation) and the last line (the cause) are kept; stack-frame variables are cleared too.
- Only errors that escape a route handler are reported; a handler that catches an error and returns a 500 itself still logs only to Render.
- Performance tracing is off, and the SDK does not hook module loading for it (`enableRuntimeChannelInjection: false`).
- `SENTRY_DEBUG=1` logs the SDK's activity, for troubleshooting.

**Readable stack traces (source maps, `QM-105`)**

The API runs minified bundles, so without source maps a stack trace reads `.next/server/chunks/_03ypxlaw_negq._.js:1:467`. The Render image build uploads the server source maps to Sentry, and the same error then shows the TypeScript file, line and surrounding code.

- How it works:
  - `apps/api/next.config.ts` wraps the config in `withSentryConfig`, with the options from `apps/api/src/lib/observability/sentryBuild.ts`. Turbopack gives every server bundle a debug ID; after compiling, the build uploads `.next/server` (bundles and source maps, which contain the source text) to Sentry. An error event carries the debug IDs of the bundles in its stack trace, and Sentry matches the two.
  - The upload is also filed under the deployed commit (`RENDER_GIT_COMMIT`), the release the running API reports. Matching does not depend on it.
  - The image ships no `.map` file: the Dockerfile deletes them after the build, and the server never served them.
- The upload token:
  - Type: an **Organization Token** (Sentry > Organization Settings > Developer Settings > Organization Tokens > Create New Token). It is the narrowest kind: Sentry fixes its permissions to CI work (the `org:ci` scope: upload source maps, create releases), and they cannot be widened. Do not use a personal token or an internal integration, which can carry any scope. Name it after the environment (for example `render-dev-source-maps`) and create one per environment, so one can be revoked alone. Sentry shows the token once.
  - Where it goes: on the Render API service, Environment > **Secret Files** > Add file, file name `SENTRY_AUTH_TOKEN`, contents the token and nothing else. Do this for `queue-manager-api-dev` and `queue-manager-api`, each in its own workspace, and choose **Save only**. A secret file is not part of Docker's layer cache key, so redeploying a commit that was already built reuses the cached build step and uploads nothing; a new commit rebuilds that step because its `RENDER_GIT_COMMIT` differs.
    - Dev: then use **Manual Deploy > Clear build cache & deploy** (dev builds `main`, which is what dev runs anyway).
    - Production: never deploy from the dashboard. Every dashboard deploy builds the head of `main`, untagged and unmigrated (`QM-106`, which took production down on 2026-12-07). The next version-tag deploy uploads by itself. To upload for the commit already running, run `render deploys create <service id> --commit <the commit /health reports> --clear-cache --wait` from the Render CLI, which rebuilds exactly that commit.
    - Do the same after replacing the token.
  - Never add it as an environment variable. Render passes a Docker service's environment variables to the image build as build arguments, and a build argument used by an instruction stays readable in the image's history. A secret file reaches the build as a BuildKit secret mount, which exists only while the one build instruction runs and is in no layer ([Render: Using Secrets with Docker](https://render.com/docs/docker-secrets)).
  - What remains exposed: Render also mounts a service's secret files in the running container, at `/etc/secrets/SENTRY_AUTH_TOKEN`. That is Render's behaviour and cannot be turned off for one file. The file is not in the image, and Render's documentation tells services to add their user to group 1000 to read secret files, so the API's user (uid 1001, not in that group) should get "permission denied". That is read from the documentation, not tested.
- Organization (`q-private-limited`), project (`queue-manager-api`) and host (`https://de.sentry.io`, the EU region) are `ARG` defaults in `apps/api/Dockerfile`. They are not secret. To change one for a service, set a Render environment variable of the same name (`SENTRY_ORG`, `SENTRY_PROJECT`, `SENTRY_URL`).
- Without the token (CI, pull requests, local builds, the GHCR image of a release) the build is the same and logs one line: `[sentry] SENTRY_AUTH_TOKEN is not set: building without uploading source maps.`
- A failed upload (Sentry unreachable, token revoked) does not fail the deploy. The build logs `[sentry] Source map upload failed, continuing the build without it: <reason>`, and stack traces from that deploy stay minified.
- Nothing else is sent from a build: the build plugin's telemetry and the Sentry CLI's (`SENTRY_CLI_NO_TELEMETRY`) are both off.
- What `withSentryConfig` changes besides the upload, in every build:
  - Stack frames in an event are named relative to the build output (`app:///_next/server/chunks/...` instead of `/app/apps/api/.next/server/chunks/...`), and each event gets a `turbopack` tag and the list of installed packages.
  - Next.js reports the experimental option `clientTraceMetadata`. It only adds trace `<meta>` tags to pages rendered inside a trace, and tracing is off.
  - No header, rewrite, tunnel route or browser SDK is added, and the release still comes from `RENDER_GIT_COMMIT` at run time.
  - Because frames are named and symbolicated differently, errors seen before this change will likely regroup into new Sentry issues after the first deploy. They are not new regressions.
- Verify after a deploy:
  1. In the Render deploy log, find `[sentry] Uploading source maps to q-private-limited/queue-manager-api at https://de.sentry.io, release <commit>.` followed by `Successfully uploaded source maps to Sentry`. If the build step is marked `CACHED` and neither line is there, the layer was reused: deploy again with the build cache cleared. If the first line ends in `no release (RENDER_GIT_COMMIT is not set)`, the upload still works; it is only not filed under a release.
  2. Send a test error (`SENTRY_TEST_TOKEN`, above). In the new Sentry issue, the top frame must read `apps/api/src/app/api/v1/health/error-test/route.ts` with the `throw new Error(...)` line shown in context.
  3. The token file must not be readable by the running API. In the Render Shell of the service run `id; ls -l /etc/secrets; test -r /etc/secrets/SENTRY_AUTH_TOKEN && echo READABLE || echo 'not readable'` (never `cat` it). Expect `not readable`. If it prints `READABLE`, any code running in the API container can upload to Sentry: file a QM Bug and remove the secret file until it is fixed.
  4. If the frame is still minified, look in Sentry under Settings > Projects > queue-manager-api > Source Maps for a bundle uploaded by that deploy. No bundle means the upload did not run or failed (step 1). A bundle with frames still minified means the event came from a different build than the upload.
- Local check without a token: `docker build -f apps/api/Dockerfile -t qm-api .` must succeed and print the "not set" line. With a token in a file kept outside the repository: add `--secret id=SENTRY_AUTH_TOKEN,src=<file>`.
- App crash reporting (Expo) is a separate ticket, done with the next native build.

## Password reset email (`QM-56`)

Forgot-password emails a one-time link (valid 15 minutes) to the web app's `/reset-password` screen through [Resend](https://resend.com). Until `RESEND_API_KEY`, `EMAIL_FROM` and `WEB_APP_URL` are all set, no email is sent and the API logs `reset email not sent: EMAIL_NOT_CONFIGURED`.

1. Create a Resend account and verify a sending domain (Resend → Domains, then add the DNS records it shows). Without a verified domain, Resend only delivers test emails to the account owner's own address.
2. Create an API key with **Sending access** only.
3. In Render → `queue-manager-api-q4co` → Environment, set:
   - `RESEND_API_KEY`: the key. Never commit it or paste it into chats or agent sessions.
   - `EMAIL_FROM`: e.g. `Queue Manager <no-reply@yourdomain>`, on the verified domain.
   - `WEB_APP_URL` comes from `render.yaml` (`https://queue-manager-web-q4co.onrender.com`).
4. Check it: on the web app, choose **Forgot your password?**, enter your own account's email, open the link, and set a new password.

Notes:
- Set both variables **before** a release that people rely on. The forgot-password screen always says "If an account exists… we've sent a reset link", because saying otherwise would reveal which emails have accounts, so the UI can't signal that email is unconfigured.
- Operator invites (`QM-67`) use the same three settings. Without them the operator is still added, the Clinic tab says the email could not be sent, and **Send new link** retries once email is configured.
- The link opens the web app (also from a phone), and the reset happens there. The native app has no app links configured. After a successful reset, every other outstanding reset link for the account stops working, and other devices are signed out within 15 minutes (access tokens expire; refresh tokens are revoked at once).
