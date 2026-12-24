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
| Android build | EAS `production` (AAB) or `preview` (APK); JavaScript fixes over the air on channel `production` / `preview` (QM-71, section 3b) | EAS `dev` (APK); over the air on channel `dev` |
| Deploys | Only when a version tag `vX.Y.Z` is pushed (QM-87): migrate, then deploy the API and the web app at the tagged commit. Both services build the `production` branch, which only that release moves (QM-106) | On every merge to `main` that can change the API: migrate, seed, deploy, wait for `/health` and `/health/ready`. The dev web app deploys on every commit |

Use development for end-to-end and device testing, with the dev demo accounts: the visitor `visitor@queue-manager-dev.example`, and for each seeded clinic `owner@<slug>.example` and `desk@<slug>.example` (see section 3, QM-85). Their password is the `DEV_SEED_DEMO_PASSWORD` secret. `e2e-visitor@queue-manager-dev.example` has the same password but belongs to the web e2e suite (QM-200): people and other agents never sign in as it.

**Why a separate Render workspace:** Render's 750 free instance-hours a month are pooled per workspace. If production is kept awake all month (the 5-minute uptime check), it uses about 730 of them. About 20 hours of dev use in the same workspace would then exhaust the pool, and Render suspends every free service until the month resets, production included. The dev workspace has its own pool. The dev API sleeps when idle, so its first request after a quiet period takes about 30-60 seconds.

The `dev` and `preview` APKs share the app id `com.queuemanager.app`, so installing one replaces the other on a phone.

### One-time setup (owner)
0. **Render:** create a second workspace for dev (free). In it, create a Blueprint from this repo with the path `render.dev.yaml`.
1. **Neon:** create a database for dev, either a new database in the same project or a new project. Don't branch from production, because a branch copies its data. Paste its pooled connection string into Render as `queue-manager-api-dev` → `DATABASE_URL`, and into GitHub as the secret `DEV_DATABASE_URL` of the `dev` environment (see "GitHub secrets: where each one lives" below). Paste its direct (unpooled) connection string into GitHub as the secret `DIRECT_DATABASE_URL` of the `dev` environment, for migrations (section 1, "Two URLs per database", QM-174).
2. **GitHub secrets**, each in the environment that section names:
   - `RENDER_DEV_DEPLOY_HOOK_URL` (`dev`): from `queue-manager-api-dev` → Settings → Deploy Hook.
   - `DEV_SEED_DEMO_PASSWORD` (`dev`): the demo accounts' password in dev.
   - `RENDER_WEB_DEPLOY_HOOK_URL` (`production-release`, QM-87): from `queue-manager-web` → Settings → Deploy Hook. Tag releases fail their preflight until it is set.
   - The repository **variable** (not secret) `DEV_DATABASE_SHA256` (QM-132): the fingerprint of the dev database, which the dev clinic review workflow checks (section 3d).
3. **DNS:** CNAMEs at GoDaddy for `api.dev` and `app.dev` → the Render hostnames of the two dev services. Render then issues TLS certificates.

### GitHub secrets: where each one lives (`QM-134`)

A **repository** secret goes to any job of any workflow, on any branch, that names it: a workflow file pushed on a branch could print the production `DATABASE_URL`. An **environment** secret goes only to a job that names its environment, and only when the run's branch or tag is one the environment allows. So every secret that reaches a database or a deploy lives in an environment, and each job that reads one names that environment. A test (`apps/api/src/test/workflowSecrets.test.ts`) fails if a workflow names a secret outside a job with the matching `environment:`, or names a secret the test doesn't know.

| Environment | Who can use it | Reviewer | Secrets | Jobs |
| --- | --- | --- | --- | --- |
| `production-release` | tags `v[0-9]*` only | none | `DATABASE_URL`, `DIRECT_DATABASE_URL` (QM-174), `SEED_DEMO_PASSWORD`, `RENDER_DEPLOY_HOOK_URL`, `RENDER_WEB_DEPLOY_HOOK_URL`, `EXPO_PRODUCTION_TOKEN` | `deploy-migrate.yml`: `production-preflight`, `production-migrate`, `production-deploy`; `mobile-eas.yml`: `build-release` (`preview`/`production` builds); `mobile-eas-update.yml`: `publish-release` (`preview`/`production` updates, after `approve`) (section 3b, QM-139) |
| `production` | tags `v*` only | the owner | `PRODUCTION_BRANCH_DEPLOY_KEY` | `deploy-migrate.yml`: `production-branch-check`, `production-branch-move` (section 3, QM-106); `mobile-eas-update.yml`: `approve`, which holds a `preview`/`production` update for approval and names no secret (section 3b) |
| `production-backup` | `main` only | none | `BACKUP_DATABASE_URL`, `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY`, `BACKUP_AGE_RECIPIENT`, `BACKUP_HEARTBEAT_URL` | `db-backup.yml` (section "Database backups") |
| `dev` | `main` only | none | `DEV_DATABASE_URL`, `DIRECT_DATABASE_URL` (QM-174), `DEV_SEED_DEMO_PASSWORD`, `RENDER_DEV_DEPLOY_HOOK_URL`, `EXPO_DEV_TOKEN` | `deploy-migrate.yml`: `dev`; `dev-review-clinics.yml`: `review`; `e2e-dev.yml`: `e2e` (`DEV_SEED_DEMO_PASSWORD`, `DEV_DATABASE_URL`; QM-142); `mobile-eas.yml`: `build-dev`; `mobile-eas-update.yml`: `publish-dev` (section 3b, QM-139) |
| (repository) | every workflow | none | none: the last one, `EXPO_TOKEN`, was deleted on 2026-12-11 after the two environment Expo tokens were proven, and the workflows no longer fall back to it (QM-139). The owner revoked its old token on expo.dev the same day | none |

Variables (not secrets) stay where they are: `DEV_DATABASE_SHA256` is a repository variable; `BACKUP_S3_ENDPOINT` and `BACKUP_S3_BUCKET` are `production-backup` variables.

**Why `production-release` and not `production`.** A release runs five jobs one after another, and each job that names an environment with a required reviewer waits for its own approval. In `production`, the three release jobs would add three approvals to the two a release already asks for, and `production-migrate` (which runs `npm ci` and Prisma) would run on a machine that holds the deploy key, which section 3 rules out. `production-release` has no reviewer. In this repository's own release workflow the database is first touched by `production-migrate`, which runs only after `production-branch-check`, so for that workflow the owner's first approval still comes before any migration, and a release still asks for approval twice, as before. That ordering is a property of the honest workflow, not a control: a different workflow at a tag can read the secrets without waiting for anyone (next paragraph). Preflight reads the secrets before the approval, but only to check that they are set.

**Residual risk: whoever can create a `v*` tag can read these secrets.** Anyone able to create a `v*` tag can read `DATABASE_URL`, `DIRECT_DATABASE_URL`, `SEED_DEMO_PASSWORD` and the deploy hooks without any approval, by tagging a commit whose workflow names `production-release`. The control is the admin-only tag ruleset ("Tags: admin only", id `29036201`: all tags; creation, update and deletion restricted; bypass: the admin role only; section 3, "The `production` branch", step 2). The owner account, which agents also use, is the only admin. Keep it that way: adding an admin, or adding a deploy key, integration or role to that ruleset's bypass list, hands out the production database.

**`dev` adds no approval.** It has no reviewer and no wait timer, so dev deploys and the dev clinic review stay unattended. Allowing only `main` makes GitHub enforce what the jobs' `if: github.ref == 'refs/heads/main'` only asked for.

**Moving the secrets into environments (owner, once).** Agents never handle these values; the owner runs every step. `gh secret set` without `--body` asks for the value, so it stays out of shell history and off the command line. GitHub never shows a stored secret again, so take each value from where it was made (Neon, Render → Settings → Deploy Hook, your password manager). An environment secret overrides a repository secret of the same name, and until it exists the jobs read the repository copy, so this order never breaks a release or a dev deploy:

1. **Create the two environments, preferably before the QM-134 merge.** If the merge comes first, the first run that names a missing environment creates it with no rules and uses the repository secrets; set the rules below at once. The `PUT` works on an existing environment too and leaves its secrets alone. **Never run this `PUT` against `production`**: a `PUT` without `reviewers` clears that environment's required reviewers, the approval gate on the deploy key. Change `production` only in Settings → Environments:
   ```bash
   # from a clone of this repository
   gh api -X PUT repos/queue-privated-limited/queue-manager/environments/production-release \
     -F 'deployment_branch_policy[protected_branches]=false' \
     -F 'deployment_branch_policy[custom_branch_policies]=true'
   gh api -X POST repos/queue-privated-limited/queue-manager/environments/production-release/deployment-branch-policies \
     -f name='v[0-9]*' -f type=tag
   gh api -X PUT repos/queue-privated-limited/queue-manager/environments/dev \
     -F 'deployment_branch_policy[protected_branches]=false' \
     -F 'deployment_branch_policy[custom_branch_policies]=true'
   gh api -X POST repos/queue-privated-limited/queue-manager/environments/dev/deployment-branch-policies \
     -f name=main -f type=branch
   ```
   Check each environment from the command line:
   ```bash
   gh api repos/queue-privated-limited/queue-manager/environments/production-release \
     --jq '{policy: .deployment_branch_policy, rules: [.protection_rules[].type]}'
   gh api repos/queue-privated-limited/queue-manager/environments/production-release/deployment-branch-policies \
     --jq '[.branch_policies[] | {name, type}]'
   gh api repos/queue-privated-limited/queue-manager/environments/dev \
     --jq '{policy: .deployment_branch_policy, rules: [.protection_rules[].type]}'
   gh api repos/queue-privated-limited/queue-manager/environments/dev/deployment-branch-policies \
     --jq '[.branch_policies[] | {name, type}]'
   ```
   Expect, for both: `policy` is `{"custom_branch_policies":true,"protected_branches":false}` and `rules` holds `branch_policy` only (no `required_reviewers`, no `wait_timer`). The policies are exactly `[{"name":"v[0-9]*","type":"tag"}]` for `production-release` and `[{"name":"main","type":"branch"}]` for `dev`. Run the same two reads for `production`: it must still list `required_reviewers` and the tag policy `v*`. `production-backup` stays as it is.
2. **Set the environment secrets** (each command asks for the value):
   ```bash
   gh secret set DATABASE_URL --env production-release                 # the production Neon pooled string
   gh secret set RENDER_DEPLOY_HOOK_URL --env production-release       # queue-manager-api → Settings → Deploy Hook
   gh secret set RENDER_WEB_DEPLOY_HOOK_URL --env production-release   # queue-manager-web → Settings → Deploy Hook
   gh secret set SEED_DEMO_PASSWORD --env production-release           # only needed to seed production; never DemoPass123! (the seed refuses it, QM-175)
   gh secret set DEV_DATABASE_URL --env dev
   gh secret set DEV_SEED_DEMO_PASSWORD --env dev
   gh secret set RENDER_DEV_DEPLOY_HOOK_URL --env dev
   gh secret list --env production-release      # names and dates only
   gh secret list --env dev
   ```
3. **Merge the QM-134 change**, if it isn't merged yet. Its merge runs the dev deploy, which now reads the `dev` environment.
   Then check the new dev values while the repository copies still exist (the environment copies already take precedence): `gh workflow run deploy-migrate.yml --ref main`, then `gh run watch`; the run must end with "Dev is serving ... and its database is reachable". Then `gh workflow run dev-review-clinics.yml --ref main -f action=list` must list the dev clinics. If either fails, fix the `dev` value with `gh secret set` before going on. The production values can only be exercised by a tag run, which step 5 covers.
4. **Delete the repository copies**, only after steps 1 to 3, and only after confirming the tag ruleset that the residual risk above rests on:
   ```bash
   gh api repos/queue-privated-limited/queue-manager/rulesets --jq '[.[] | {id, name, target, enforcement}]'
   gh api repos/queue-privated-limited/queue-manager/rulesets/29036201 \
     --jq '{name, target, enforcement, include: .conditions.ref_name.include, exclude: .conditions.ref_name.exclude, rules: [.rules[].type], bypass: .bypass_actors}'
   ```
   Confirm: `target` is `tag`, `enforcement` is `active`, `include` is `["~ALL"]` with nothing excluded, `rules` contains `creation`, `update` and `deletion`, and `bypass` lists only the admin role (`"actor_type": "RepositoryRole"`, `"actor_id": 5`), with no `DeployKey`, `Integration` or other role. If anything differs, fix the ruleset (Settings → Rules → Rulesets) before deleting anything.
   ```bash
   gh secret delete DATABASE_URL
   gh secret delete SEED_DEMO_PASSWORD
   gh secret delete RENDER_DEPLOY_HOOK_URL
   gh secret delete RENDER_WEB_DEPLOY_HOOK_URL
   gh secret delete DEV_DATABASE_URL
   gh secret delete DEV_SEED_DEMO_PASSWORD
   gh secret delete RENDER_DEV_DEPLOY_HOOK_URL
   gh secret list    # none of the secrets the workflows use (EXPO_TOKEN went in QM-139); look into any other entry
   ```
5. **Verify**, now that only the environment copies exist:
   - Dev: run the two checks from step 3 again. The `dev` job's preflight fails at once if a `dev` secret is missing.
   - Production: the next version tag. `production-preflight` fails before anything is touched if `DATABASE_URL` is empty or a hook is not a Render deploy hook URL; a wrong `DATABASE_URL` fails `production-migrate`, before the `production` branch moves or anything deploys. The run must end green with the API and the web app on the tag's commit (section 4).
   - Backup: unchanged (it has always used `production-backup`). The next nightly **Database backup** run must still end with `Uploaded s3://...`; to check sooner, `gh workflow run db-backup.yml --ref main`.
   - Settings → Environments shows deployments to `dev` and `production-release` from these runs. Every tag run records a `production-release` deployment as soon as `production-preflight` starts, so a release that stopped in preflight shows there as a failed deployment; nothing was touched.

If a value may have leaked, rotate it at its source (Neon password reset, Render → regenerate the deploy hook), then `gh secret set` the new value in its environment.

## 1. Provision Neon PostgreSQL (Free)
1. Create a free project at [neon.tech](https://neon.tech) (no credit card required) in **AWS Asia Pacific (Singapore)** (`aws-ap-southeast-1`), matching `region: singapore` in [render.yaml](../../render.yaml).
2. Copy the PostgreSQL connection strings (`postgresql://...?sslmode=require`): both of them, as below.

### Two URLs per database (`QM-174`)

Each Neon database (dev and production) has two connection strings, and each has one job:

| URL | Host | Used by | Where it lives |
| --- | --- | --- | --- |
| **Pooled** | `ep-...-pooler.<region>.aws.neon.tech` | the API on Render, and the seed steps of `deploy-migrate.yml` | Render `DATABASE_URL`; GitHub `DEV_DATABASE_URL` (`dev`) and `DATABASE_URL` (`production-release`) |
| **Direct** | `ep-....<region>.aws.neon.tech` (no `-pooler`) | `prisma migrate deploy` in `deploy-migrate.yml`, nothing else | GitHub `DIRECT_DATABASE_URL`, in `dev` and in `production-release` (same name, each environment's own database) |

Why: the pooled host is PgBouncer in transaction mode. `prisma migrate deploy` takes a session-level advisory lock (`pg_advisory_lock(72707369)`); through the pooler, the lock and its unlock can run on different server connections, so the lock is left held on a pooled connection and the next migrate times out (`P1002`; dev deploy run 48838066401 on 2026-12-11). Prisma documents that Migrate needs a direct connection. The app's short queries are what the pooler is for, so it keeps the pooled URL.

**Getting the direct URL.** Neon console → the project → **Connect** → choose the branch and database → turn **Connection pooling** off. The host loses `-pooler`; copy that string. Set it without putting the value on the command line: `gh secret set DIRECT_DATABASE_URL --env dev` (dev's database) and `gh secret set DIRECT_DATABASE_URL --env production-release` (production's), each of which asks for the value.

**The guard.** Before each migration, `deploy-migrate.yml` runs `.github/scripts/check-direct-database-url.sh` with `DIRECT_DATABASE_URL` and the same environment's pooled URL (`DEV_DATABASE_URL` or `DATABASE_URL`). It fails the job unless the direct URL is a `postgres://`/`postgresql://` URL whose host is a plain DNS name without `-pooler`, whose query holds only `sslmode`, `channel_binding`, `sslnegotiation`, `connect_timeout`, `application_name` or `schema` (so `?host=`, `hostaddr`, `dbname`, `pgbouncer` and the like can't move the connection; the list review-clinics allows, QM-132), and whose host, user, database and `schema` option (`public` when absent) equal the pooled URL's with `-pooler` taken out. The direct URL is checked untrimmed, as `migrate deploy` gets it, so any whitespace or line break in it fails. The secret has the same name in `dev` and `production-release`, so that last check is what stops production's URL pasted into `dev` (every merge would migrate production) or dev's into `production-release`. It prints only the outcome, never a URL, host, user or database, and masks the host, user and database for the rest of the job: Prisma prints the datasource host and database on every `migrate deploy`, and GitHub masks only the whole secret. Masking is by value, so the masked user and database names also blank the same words anywhere else in that job's log (Neon's default `neondb` or `neondb_owner`, for example). In a release it runs in preflight too, so a bad URL stops the release before the owner is asked to approve. `apps/api/src/test/migrateDirectUrl.test.ts` checks that every Neon migrate step reads `DIRECT_DATABASE_URL` and runs only the migration, that the guard comes first with both URLs, and runs the guard on sample URLs.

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
2. Serve `apps/mobile/dist` locally with the exact header values (any static server with an `index.html` fallback) and open `/`, `/login`, `/register`, `/forgot-password`, `/reset-password`, `/verify-email`, `/privacy`, `/delete-account`, then sign in as a visitor, an operator and a provider.
3. The browser console must show no `Content Security Policy` errors, the brand fonts must load, and API calls must succeed.

After a deploy, confirm with `curl -sI https://queue-manager-web-q4co.onrender.com/ | grep -i -E "content-security|strict-transport"`.

## 3. Migrations & Deploys (`QM-61`, `QM-87`)

Nothing auto-deploys to production (`autoDeployTrigger: "off"` for both the API and the web app in `render.yaml`), and both production services build the `production` branch, not `main` (`branch: production`, QM-106; see "The `production` branch" below). **Actions → Migrate & Deploy (dev on merge, production on tag)** (`.github/workflows/deploy-migrate.yml`) does all of it:

- **A merge to `main`** that can change the API image or schema (`apps/api`, `packages/shared`, `package.json`, `package-lock.json`, `tsconfig.base.json`, `.dockerignore`, `render.yaml`, `render.dev.yaml`, or the workflow itself) migrates, seeds and deploys **dev**, then waits until dev serves the commit with its database ready. Production is not touched.
- **A version tag** (`vX.Y.Z`) releases that commit to **production**, in five jobs that run one after another (six things):

1. **Preflight.** Checks the `DATABASE_URL`, `RENDER_DEPLOY_HOOK_URL` and `RENDER_WEB_DEPLOY_HOOK_URL` secrets (of the `production-release` environment, QM-134) *before* touching the database, and that `DIRECT_DATABASE_URL` names production's database over a direct host (QM-174). The tag must be a `vX.Y.Z` tag on a commit on `main`, and it must not be older than what production already runs (no rollback by tag). If production cannot report its version, the release stops; when production is down, start the workflow manually from the tag with `production_down` ticked. Preflight then waits up to 30 minutes until the tagged commit has passed the tests (QM-110). Either CI's run on the push to `main` or the Release workflow's `verify` job for this tag counts. A failed or missing test run stops the release before the database is touched. After the dev check, a separate job (`production-branch-check`) confirms that the `production` branch exists, that the release only moves it forward, and that the deploy key can write (`.github/scripts/production-branch.sh check`).
2. **Dev check.** Waits up to 30 minutes until dev is healthy on a commit that covers the release: the tagged commit itself, a later one, or an earlier one when nothing since then changed the API. A release whose API changes were never deployed to dev does not reach production. The check covers the dev API; the dev web app deploys on its own on every commit. Then, still before the approval, the **E2E (dev) gate** (QM-180) requires a green `E2E (dev)` commit status (the dev Playwright suite, `e2e-dev.yml`): on the tagged commit itself, or else on one of the 10 newest commits on `main` after it (they all contain it; dev's suite often tests only the newest of several merges, and a newer green commit may hold a fix the tag lacks, an accepted risk). A `failure` status on the tagged commit stops the release at once. An `error` status means its e2e run was cancelled (a newer queued run displaced it) and counts as no result. With no result, the gate waits until the dev web app's `/version.json` serves the tag or a newer commit, then dispatches `e2e-dev.yml` from `main` (a dispatch tests what dev serves and posts no status, so the gate reads that run's conclusion), dispatches once more if that run is cancelled, and checks the newer commits again about every 5 minutes. It gives up after 45 minutes; a suite queued behind another can take up to an hour, so then re-run the failed jobs once it is green. Three failed dispatches in a row stop it with a message naming the dispatch. The job's token gets `statuses: read` and `actions: write` for this; no secret is used.
3. **Migrate.** Checks again that `DIRECT_DATABASE_URL` names production's database over a direct host, then runs `prisma migrate deploy` against Neon over that direct (unpooled) connection (QM-174). Seeding, when asked, is a separate step over the pooled `DATABASE_URL`.
4. **Move the `production` branch.** Fast-forwards it to the tagged commit (`production-branch.sh move`, job `production-branch-move`). This comes after the migration, so the head of `production` is always code the production database has the schema for.
5. **Deploy the API.** Calls the Render deploy hook with `&ref=<that commit>` and polls `/api/v1/health` until it reports that commit (from Render's `RENDER_GIT_COMMIT`). Then `/api/v1/health/ready` must answer 200: the database is reachable and has every migration the build ships with. If it reports the schema as behind three checks in a row, the run fails at once instead of waiting: the service's `DATABASE_URL` is then not the database the job migrated.
6. **Deploy the web app.** Only after the API is serving the release and is ready, calls the web app's deploy hook with the same commit and polls `/version.json` (written by the web build) until it reports it.

If a build, health check or readiness check fails, that step turns the run red within 30 minutes (20 for the web app) instead of passing silently. Each environment deploys one run at a time, and none is cancelled mid-migration.

**The migrate lock timed out (`P1002`, "Timed out trying to acquire a postgres advisory lock").** Another migrate holds Prisma's advisory lock, or a lock was leaked by a migrate that ran through the `-pooler` host (QM-174). The direct URL and its guard prevent the second cause. A leaked lock is released when Neon recycles the pooled server connection that holds it, so wait a few minutes and re-run the failed job (dev: the merge's run; production: the tag's run, **Re-run failed jobs**). Nothing was migrated: the lock is taken before any migration runs. If it times out again, check that no other migrate is running (one deploy per environment runs at a time) and that `DIRECT_DATABASE_URL` has no `-pooler` host.

**A migration failed** (for example a data migration hit its `lock_timeout`, QM-159). Prisma records the failed migration in `_prisma_migrations`, and every later `prisma migrate deploy` stops with `P3009` until it is resolved, so re-running the job alone doesn't help:
1. Confirm it rolled back. A migration file runs as one transaction, so a failed one changed nothing. The job log names the failing statement. `npx prisma migrate status` (with `DATABASE_URL` set explicitly to that database) lists it as failed.
2. Mark it rolled back, with `DATABASE_URL` set explicitly to the same database: `DATABASE_URL=<that database> npx prisma migrate resolve --rolled-back <migration folder name>` (in `apps/api`).
3. Re-run the failed job (dev: the merge's run; production: the tag's run, from **Re-run failed jobs**). Its `migrate deploy` applies the migration again.

**Releasing.** Test the sprint's work on dev (web at `app.dev.shubham-yadav.in`, an Android emulator or phone with the EAS `dev` APK). Merge the release-prep PR (version bump, and the changelog collected with `node scripts/collect-changes.mjs vX.Y.Z <YYYY-MM-DD>`; title `chore(QM-<id>): prepare release vX.Y.Z ...`). Check that `changes/` on the commit to tag holds only `README.md`: a fragment merged after the script ran isn't collected and would ship unlisted, so collect it in a follow-up release PR first. Check that the commit to tag has a green **E2E (dev)** status (`gh api repos/<owner>/<repo>/commits/<commit>/statuses -q '[.[] | select(.context == "E2E (dev)")][0].state'` prints `success`); if it is red, fix or re-run it first, because the tag run's E2E (dev) gate (QM-180) stops the release before the approval otherwise. If it has none, the gate dispatches the suite itself and waits up to 45 minutes. Then push the tag: `git tag -a vX.Y.Z -m "Release vX.Y.Z: <summary>" <commit on main> && git push origin vX.Y.Z`. The tag also starts the Release workflow, which publishes the Docker image and the GitHub release.

**Urgent fixes.** Merge the fix to `main`, confirm it on dev, and push a patch tag (`vX.Y.(Z+1)`). That releases everything on `main` up to the tag, so keep `main` releasable; if it isn't, revert the unfinished work first.

**What still applies at merge time.** Render syncs `render.yaml` from `main` when it changes (the Blueprint's own branch stays `main`; only the services build `production`). Settings that take effect without a deploy (response headers, redirect rules, environment variable values) reach production when the change merges, not when a tag is pushed. Render's documentation also says a sync redeploys the services whose configuration changed; that deploy builds the head of `production`, so it is the released code with the new settings. Treat a `render.yaml` change as a production change and review it that way.

### The `production` branch (`QM-106`)

On 2026-12-07 an environment variable was saved on the production API with **Save and deploy**. Render rebuilt the head of `main`, which was ahead of the release and needed three migrations production had not had, and every request that read a location or a user failed for about nine minutes. `/health` and `/health/ready` both stayed green.

Since then the production API and web app build the `production` branch (`branch: production` in `render.yaml`):

- Nobody commits to it and nothing merges into it. Its head is always the commit of the last release.
- Only the production job moves it (step 4 above), with a deploy key, and only forward.
- Whatever starts a build of a production service, the build is of released code that the database is already migrated for.

**What the Render dashboard does to a production service now**

| Action | What it deploys |
| --- | --- |
| Manual Deploy → Deploy latest commit | Rebuilds the head of `production`: the last release. |
| Manual Deploy → Clear build cache & deploy | The same, with an empty build cache. |
| Manual Deploy → Restart service | The commit already running, with the environment variables it already had. New values are not picked up. |
| Environment → Save, rebuild, and deploy | A new build of the head of `production`, with the new values. |
| Environment → Save and deploy | Render documents this as the existing build with the new values. On 2026-12-07 it built the head of the branch instead. Either way it is now the last release. |
| Environment → Save only | Nothing until the next deploy. |
| Rollback | The chosen earlier deploy's build, without rebuilding. |
| Manual Deploy → Deploy a specific commit | **Any commit in the repository, released or not. Never use it on production**, and the same goes for `render deploys create --commit` with anything but a released commit. This is the one way left to ship unreleased code by hand. |

Two limits:

- If the last release run went red after step 4, the head of `production` is that release even though production may still serve the one before. Finish or fix that release before using any deploy button.
- A dashboard deploy of one service does not redeploy the other. The release deploys the API first and the web app second, for a reason.

**Changing a production environment variable**

1. Note the running commit: `curl -s https://queue-manager-api-q4co.onrender.com/api/v1/health | jq -r .commit` (for the web app, `/version.json`).
2. In the dashboard, edit the value and choose **Save only**.
3. Deploy exactly that commit from the [Render CLI](https://render.com/docs/cli): `render deploys create <service id> --commit <the commit from step 1> --wait`. The service id (`srv-...`) is in the service's dashboard URL and in `render services`.
4. Check it: `/api/v1/health` reports the same commit, and `curl -s -o /dev/null -w '%{http_code}\n' https://queue-manager-api-q4co.onrender.com/api/v1/health/ready` prints `200`.

Naming the commit means the result does not depend on where a branch points. The dashboard's save-and-deploy buttons now also end on released code (table above), but this is the procedure to follow. A variable set in `render.yaml` is changed there instead, in a pull request: a value typed in the dashboard is overwritten by the next Blueprint sync.

**If it goes wrong** (production serves something unexpected, or `/health/ready` is 503 with `"schema": "behind"`): deploy the last release again with `render deploys create <service id> --commit <last released commit> --wait`. The last released commit is the head of `production`: `git ls-remote origin refs/heads/production`.

**Rolling back.** Render's rollback (or `render deploys create ... --commit <older release>`) puts older code on a newer schema, which is safe only while migrations follow the expand-then-contract rule below. The `production` branch still points at the newer release afterwards, so a dashboard deploy would bring that release back: leave the buttons alone until a fix is released, or move the branch back by hand as a repository admin (`git fetch origin production && git push --force-with-lease origin <older release commit>:production`). The next release moves it forward again. **Clinic review (QM-81, ADR-007):** code older than QM-81 doesn't read `Organization.reviewStatus`, so rolling the API back past it shows visitors every clinic that is pending, rejected or suspended, and lets them join it. Check `review-clinics list --status=ALL` first and prefer fixing forward.

**One-time setup (owner)**, in this order, because Render must never see `branch: production` before the branch exists:

1. Create the branch at the commit production runs: `git push origin <commit /health reports>:refs/heads/production`.
2. Limit what a deploy key can push to, **before any key exists**, with four rulesets (GitHub → repository Settings → Rules → Rulesets). A deploy key with write access is not tied to one branch: by itself it can push to any branch or tag, and it does not expire.
   - **Tags**: target all tags; rules **Restrict creations**, **Restrict updates**, **Restrict deletions**; bypass list: the repository admin role only. This is the rule the key's safety rests on. The two jobs that hold the key run the workflow and the script of the tagged commit, so whoever can create a `v*` tag on a commit of their choosing can run their own code with the key. With this ruleset only an admin can.
   - **`production` branch, updates**: target `production`; rule **Restrict updates**; bypass list: **Deploy keys** and the repository admin role.
   - **`production` branch, history**: target `production`; rules **Restrict deletions** and **Block force pushes**; bypass list: the repository admin role only (for a manual move back after a rollback). The key can then only move the branch forward, which is all the workflow does.
   - **Every other branch**: target all branches, excluding `production`; rules **Restrict creations**, **Restrict updates**, **Restrict deletions**; bypass list: the repository roles that push branches (admin, maintain, write), Dependabot, and any installed GitHub App that pushes branches. **Deploy keys are not on this list**, so the key cannot touch `main` or any other branch. Whatever already protects `main` (pull requests, the `verify` check) stays as it is.
   - A ruleset's "Deploy keys" bypass covers every deploy key of the repository. Keep this one as the only deploy key with write access.
3. Create the `production` environment, then the key that only it can read:
   - Settings → Environments → New environment, named `production`. Create it by hand before the first release: a workflow run that names a missing environment creates it with no rules.
   - Under **Deployment branches and tags** choose **Selected branches and tags** and add one rule of type **Tag**: `v*`. A run from `main` or from a pull request can then not read the environment's secrets.
   - Add yourself as a **required reviewer** (leave "Prevent self-review" off; this repository has it set up, and agents rely on it as the production approval gate). Each release then waits for your approval twice, for the check and for the move, and a tag alone is not enough to use the key.
   - Create a key pair: `ssh-keygen -t ed25519 -N "" -C qm-production-branch -f qm-production-branch`.
   - Add `qm-production-branch.pub` under Settings → Deploy keys with **Allow write access**.
   - Add the contents of `qm-production-branch` as the **environment** secret `PRODUCTION_BRANCH_DEPLOY_KEY` (Settings → Environments → `production` → Add environment secret). Never add it as a repository secret: every workflow could read that. If it was ever added as one, delete that secret and make a new key.
   - Delete both files.
   - To replace the key, repeat the last four steps and delete the old deploy key.

   Why a key at all: the workflow's own token would need no stored secret, but GitHub refuses a push from it when the commits being added change a file under `.github/workflows` (`refusing to allow a GitHub App to create or update workflow ... without workflows permission`), and that permission cannot be given to it. A release often contains such a change. The token also cannot be put on a ruleset's bypass list, so `production` could not be locked.

   How the key is kept apart inside the workflow: only the jobs `production-branch-check` and `production-branch-move` name the `production` environment. Each checks out the repository and runs `.github/scripts/production-branch.sh`, nothing else. `npm ci` and the migration run in a different job, on a different runner, so no dependency code is ever on a machine that holds the key. Keep it that way: never add a step to those two jobs. The database URL and the deploy hooks are in the separate `production-release` environment (QM-134, "GitHub secrets: where each one lives"), so the key jobs never see them and the migrate and deploy jobs never see the key.
4. In the Render dashboard, set **Settings → Build & Deploy → Branch** to `production` on `queue-manager-api` and on `queue-manager-web`. If Render starts a deploy, it must be of the commit from step 1.
5. Merge the change that sets `branch: production` in `render.yaml`. The Blueprint sync then finds the services already on that branch.
6. Confirm in the dashboard that both services show Branch `production` and Auto-Deploy **Off**, and that `/api/v1/health` and `/version.json` still report the commit from step 1.

The dev services (`render.dev.yaml`) keep building `main`: dev is where `main` is meant to run, and its database is migrated on every merge.

**Migration rule (expand, then contract).** The previous API version keeps serving between the migration and the deploy, so every migration must work with both versions:
- Add columns as nullable or with a default; add tables freely.
- Never rename or drop a column the live code reads in the same release. First ship the code that stops using it, and wait for that run to finish green (deployed and serving). Only then drop the column in a later migration.

**Operating notes:**
- If a release stopped because the tests failed in the Release workflow and the failure was flaky, re-run the Release workflow first. Re-run "Migrate & Deploy" only once that `verify` job is running again or has passed; a re-run started before then sees the old failure and stops again (QM-110).
- Don't re-run a release run once a later release has shipped. "Re-run failed jobs" does not repeat the preflight, so the migrate and deploy jobs check for themselves that the `production` branch has not moved past their commit, and stop if it has.
- Don't roll back by pushing or re-running an older tag: the preflight refuses a tag older than what production runs, or one that would move the `production` branch backwards. Roll back by reverting on `main` and tagging a patch release, or use Render's rollback when it's safe for the current schema (see "Rolling back" above).
- A red run *after* the migrate step means the schema is ahead of the code. Fix forward quickly: the old code is still serving against the new schema, which is fine only if the migration was backward-compatible. `/health/ready` stays 200 in that state: a database ahead of the code is expected during every release.
- After changing `render.yaml`, confirm in the Render dashboard that Auto-Deploy is **Off** and Branch is `production` for both the production API and the production web app (Blueprint sync).

Dev is seeded on every run with `db:seed:dev` (it needs the `DEV_SEED_DEMO_PASSWORD` secret each time): the clinics, dental clinics and small hospitals of Goregaon East from OpenStreetMap, each with a demo owner and front-desk account (`owner@<slug>.example`, `desk@<slug>.example`), plus one demo visitor (`visitor@queue-manager-dev.example`) and the e2e suite's own visitor (`e2e-visitor@queue-manager-dev.example`, QM-200). Each visitor gets its demo phone number back on every run, since joining a queue needs one (QM-205). The list is in `apps/api/src/lib/dev/devClinics.ts` (QM-85). Every listing's address says it is a test listing. That script refuses to run without `SEED_DEV_DATA=true`, which only the dev job sets, so production never gets this data, and dev does not get the production demo clinic; the `seed` input only adds a **production** seed. To re-run a release, or to seed production demo data (`seed: true`, needs `SEED_DEMO_PASSWORD`), start the workflow manually from the Actions tab and choose the version **tag** as the ref. A manual run from `main` only redeploys dev. To run migrations locally (always name the database: without `DATABASE_URL` these commands stop with `DATABASE_URL is not set` rather than pick one, QM-117; local setup is in the README's "Local Development"):

```bash
DATABASE_URL="postgresql://..." npm run db:deploy --workspace=@qm/api
DATABASE_URL="postgresql://..." SEED_DEMO_PASSWORD="<random-strong-password>" npm run db:seed --workspace=@qm/api
```
> The repo is public, so never seed production with the public demo password (`DemoPass123!`, in `.env.example` and `docker-compose.yml`): it would expose working demo `OPERATOR` / `SERVICE_PROVIDER` logins. Since QM-175 both seeds (`db:seed`, `db:seed:dev`) fail closed before touching the database: with `SEED_DEMO_PASSWORD` unset or empty they stop with "Refusing to seed: SEED_DEMO_PASSWORD is not set" (there is no default), and they accept the public password only for a local database (host `localhost`, `127.0.0.1`, `[::1]` or the Compose service `postgres`, with no query options but `schema` and `sslmode`, since `?host=` or `?hostaddr=` would replace the host). Accepted residual risk: "local" is judged from the URL without resolving it, so a tunnel or proxy listening on localhost that forwards to a remote database, or a `postgres` name that resolves elsewhere, counts as local; never point one at production and seed with the public password. The workflow's dev and production seed steps also check their secret themselves, because **Re-run failed jobs** on `production-migrate` skips `production-preflight`'s check.

## 3b. Over-the-air updates for Android (`QM-71`)

Installed Android builds take JavaScript-only fixes without a reinstall, through `expo-updates` and EAS Update. The policy and the reasons are in [ADR-004](../02-architecture/ADR-004-Over-The-Air-Updates.md).

**How a phone gets an update.** Each build belongs to the EAS channel named after its build profile:

| Build profile | Channel | API the update must talk to |
| --- | --- | --- |
| `dev` (APK) | `dev` | dev API |
| `preview` (APK) | `preview` | production API |
| `production` (AAB, Play) | `production` | production API |
| `development` (dev client) | `development` | loads code from the dev server; not used for updates |

On every cold start the app asks its channel for a newer update **built for the same native code** (its runtime fingerprint), and waits at most 3 seconds. If the update downloads in time the app starts on it; otherwise (slow, offline, or the update service unreachable) the app opens the version it has, and an update that finishes in the background is used from the next launch. Resuming the app from the background doesn't check. If a new update crashes right after launch, `expo-updates` goes back to the previous one on that phone.

Builds of `0.8.0` and older have no `expo-updates`: they need one reinstall of a newer build.

**Over the air, or a new build?**

| Ships over the air | Needs a new build |
| --- | --- |
| Changes to `apps/mobile/app`, `apps/mobile/src` and the `packages/shared` code they use | Adding, removing or upgrading a package with native code (`npx expo install` of a module with an `android/` folder), an Expo SDK or React Native upgrade |
| Text, styles, layouts, images and fonts loaded from JavaScript | `app.json` changes to native settings: plugins, permissions, icon, splash, package id, scheme, `updates`, `runtimeVersion` |
| Fixes that work with the API already released to the channel's API | `eas.json` build profile changes: build type, distribution, signing, a profile's `channel` or `env` |

The runtime version is a fingerprint of the native code (ADR-004; `package.json` scripts and the app `version` are left out, see `apps/mobile/fingerprint.config.js`). For the first two rows of the right-hand column (native packages, SDK upgrades, native `app.json` settings) the fingerprint enforces the rule: the change gives a new runtime, an update built from it only reaches builds made from the same native code, and phones on older builds keep what they have until they install a new build. **`eas.json` is not part of the fingerprint**, so its changes need a new build by rule only: a changed profile `channel` or build setting only applies to builds made after it, and phones already installed keep their old channel and settings. A changed profile `env.EXPO_PUBLIC_API_URL` is the exception to watch: the update workflow reads it at publish time, so the next update would point existing builds at the new URL. Change it only together with new builds for that profile. The app `version` doesn't take part, so a JavaScript-only release (`v0.8.1`) reaches phones still on the `v0.8.0` build.

**Publishing an update.** Only through **Actions → Mobile EAS Update**, never `eas update` from a laptop:

1. Pick the ref under **Use workflow from**:
   - **dev:** `main`; the workflow and the `dev` environment refuse anything else. Dev APKs are built from `main`.
   - **preview / production:** a release tag `vX.Y.Z`; the workflow refuses anything else. An urgent fix is released the usual way first (merge to `main`, confirm on dev, push a patch tag, section 3), which also releases the API it talks to. Then run the workflow from that tag.
2. Choose the channel and write a message naming the ticket (`QM-123: …`). The workflow adds the ref and short sha.
3. **preview** and **production** wait for approval in the `production` environment (the `approve` job), like a release (preview APKs use the production API); then `publish-release` publishes with the production Expo token from `production-release`. **dev** runs without approval, as `publish-dev` in the `dev` environment.
4. The workflow typechecks and tests the app, bundles Android with the channel's API URL from `eas.json`, refuses to publish if the bundle doesn't contain it, then publishes. The run summary shows the runtime version and the update group id. Keep the group id for a rollback.
5. Check it on a phone on that channel: close the app fully, open it, and the fix should be there (on a slow connection, close and open once more). If nothing arrives, compare the summary's runtime version with the build's on expo.dev: a different one means the phone's build has other native code and needs a new build.

**Rolling back an update.** The one thing done from the owner's machine, since it only re-sends code that was already published or built. Find the last good update group **on the same runtime version** as the bad one (`npx eas-cli@28.2.0 update:list --branch <channel> --runtime-version <runtime version from the run summary> --json`, or expo.dev → the project → Updates); a group for another runtime reaches none of the affected phones. Then publish it again to the channel:

```bash
cd apps/mobile
npx eas-cli@28.2.0 update:republish --group <last good group id> --platform android --message "Roll back QM-123"
# or, to go back to the code inside the installed build:
npx eas-cli@28.2.0 update:roll-back-to-embedded --channel <channel> --platform android --runtime-version <runtime version from the run summary> --message "Roll back QM-123"
```

Phones move to the rollback on their next launch, like any update. Then fix forward on `main` as usual.

**Who can publish.** Without update code signing (a paid EAS plan feature, see ADR-004), anyone with an Expo token for this project can publish. Those are the two robot tokens below and the owner's Expo account (2FA on): treat all three like the production deploy secrets.

### Expo tokens (`QM-139`)

Two Expo robot users, each with its own token in its own GitHub environment, so no workflow on another branch can publish a build or an update:

| Token (GitHub secret) | Expo robot and role | Environment: who can use it | Jobs | Publishes |
| --- | --- | --- | --- | --- |
| `EXPO_PRODUCTION_TOKEN` | `github-actions-production`, **Release Manager** | `production-release`: tags `v[0-9]*` only, no reviewer | `mobile-eas.yml` `build-release`; `mobile-eas-update.yml` `publish-release`, after `approve` | `preview` and `production` builds (and the Play submission); updates to the `preview` and `production` channels |
| `EXPO_DEV_TOKEN` | `github-actions-dev`, **Developer** | `dev`: `main` only, no reviewer | `mobile-eas.yml` `build-dev`; `mobile-eas-update.yml` `publish-dev` | `dev` builds; updates to the `dev` channel |

Approvals stay as they were: a `preview` or `production` update waits once for the owner in the `production` environment (the `approve` job, which names no secret and installs nothing), and builds and `dev` updates ask for none. Each job also checks its ref and stops with a clear message: `dev` from `main`, `preview` and `production` from a `vX.Y.Z` tag. The guard test (`workflowSecrets.test.ts`) fails if a workflow names either token outside its environment's jobs, names the old repository `EXPO_TOKEN` at all, or names more than one secret in one expression (so no `|| secrets.…` fallback can come back). Each job reads only its environment's token; if that token is missing the job stops with "No Expo token. Set EXPO_… in this job's GitHub environment".

**Status (2026-12-11).** Both environment tokens are set and proven: `EXPO_DEV_TOKEN` published `dev` updates, and `EXPO_PRODUCTION_TOKEN` published the v0.10.0 `preview` update `a726e610` as `github-actions-production` (robot). The repository secret `EXPO_TOKEN` was then deleted from GitHub, and the workflows' `|| secrets.EXPO_TOKEN` fallbacks were removed (QM-139). **Deleting a GitHub secret doesn't revoke the token in Expo:** the owner revoked the old token that `EXPO_TOKEN` held on expo.dev the same day, under Settings → **Access tokens**. The steps below are how the tokens were set up, kept for re-creating one.

**What Expo can and can't restrict** (Expo docs, checked 2026-12-11):
- **A robot token can't be limited to a project, a channel, a build profile or an EAS environment.** "Tokens for robot users cannot be limited. To limit what a robot user can do, assign a role to the robot user" ([Programmatic access](https://docs.expo.dev/accounts/programmatic-access/)). A role applies to every project of the account (`q-private-limited`). Separating by project would need a second Expo account.
- **Roles.** A Developer "can create new projects, make new builds, release updates, and manage credentials"; a Release Manager "can manage protected resources, including publishing updates to protected channels"; a Viewer can't change anything ([Account types, manage access](https://docs.expo.dev/accounts/account-types/#manage-access)).
- **Protected channels are the one channel-level control.** On a protected channel only Release Managers, Admins and Owners can publish, republish or roll back; "Developers can publish to branches that no protected channel points to" ([Protected resources](https://docs.expo.dev/eas/protected-resources/)). The protection also covers editing or deleting the channel and starting or ending a rollout, so a Developer can't re-point it at a branch it can publish to. With `production` and `preview` protected (step 6 below), the dev token can't publish an update that reaches phones on the production API, even from `main`.
- **Builds aren't channel publishes.** A Developer token can still start a `preview` or `production` build, and, with the Play service-account key stored in EAS, a draft release on Play's internal track. Expo's **Protect credentials** setting would stop that, but it would also stop `dev` builds, which use the same Android app and signing credentials. eas.json's `build.<profile>.permissions.account.role` ([eas.json](https://docs.expo.dev/eas/json/)) is read from the branch being built, so it only limits honest builds; it isn't used. A Developer also manages credentials, which likely includes downloading the Android upload keystore through `eas credentials`. So for builds and credentials the control is GitHub's: the dev token reaches only `main`, where every change is a reviewed pull request, and a draft Play release still needs the owner to roll it out.
- **No expiry.** The docs give no expiry for robot tokens and don't say whether a token is shown again; treat it as shown once. Revoking is deleting the token on the account's Access tokens page. Audit logs of token use are an Enterprise feature ([Audit logs](https://docs.expo.dev/accounts/audit-logs/)), so the trail is each update's and build's "by" on expo.dev and the GitHub run that published it.
- **Residual risk: whoever can create a `v*` tag can publish to `production` without approval**, by tagging a commit whose workflow names `production-release`, the same as the production database (section "GitHub secrets: where each one lives"). The admin-only tag ruleset is the control.

**Setting up the tokens (owner, once).** Agents never handle these values. `gh secret set` without `--body` asks for the value, so it stays out of shell history. This order was followed once, while the jobs still fell back to the repository `EXPO_TOKEN`; that fallback and the repository secret are gone now (status above), so a job whose environment token is missing fails instead of falling back:

1. **Create the robots** in Expo, at expo.dev → the `q-private-limited` account → Settings → **Access tokens** (`https://expo.dev/accounts/q-private-limited/settings/access-tokens`), signed in as the owner:
   - Robot `github-actions-dev`, role **Developer**. Create a token for it named `github-dev`; copy it.
   - Robot `github-actions-production`, role **Release Manager**. Create a token for it named `github-production`; copy it.
   If **Release Manager** isn't offered on this plan, give the production robot **Developer**, skip step 6, and tell QM-139 that the Expo-side separation is missing: the dev token could then publish a production update from `main`.
2. **Set the GitHub secrets** (each command asks for the value; paste the matching token):
   ```bash
   gh secret set EXPO_DEV_TOKEN --env dev
   gh secret set EXPO_PRODUCTION_TOKEN --env production-release
   gh secret list --env dev                  # names and dates only
   gh secret list --env production-release
   ```
3. **Merge the QM-139 change**, if it isn't merged yet. **Workflows run as they are at the chosen ref**, so a tag cut before this merge still runs the old single-token workflow on the repository `EXPO_TOKEN`. Until step 7 that keeps working; after it, a `preview` or `production` build or update needs a tag cut after the merge (a patch tag if nothing else is due).
4. **Check the dev token** from `main` (the repository copy still exists, but the environment copy takes precedence):
   ```bash
   gh workflow run mobile-eas-update.yml --ref main -f channel=dev -f message="QM-139: check the dev token"
   gh run watch          # no approval asked; ends with "EAS update published to `dev`"
   ```
   On expo.dev → the project → Updates, the new `dev` update must show `github-actions-dev` as its publisher. If it shows anything else, set `EXPO_DEV_TOKEN` again (step 2).
5. **Check the production token from the first release tag cut after the merge**, never an older one:
   ```bash
   gh workflow run mobile-eas.yml --ref <first vX.Y.Z tag after the merge> -f profile=preview -f platform=android
   gh run watch          # no approval asked; the summary links the queued build
   ```
   The build on expo.dev must show `github-actions-production` as its starter. The `preview` build ships nothing to phones by itself; cancel it on expo.dev if it isn't wanted. That release's over-the-air update, if it has one, checks the same token in `publish-release`. Don't go on to step 7 until this passes.
6. **Protect the channels that reach the production API**, from a clone, signed in to eas-cli as the owner:
   ```bash
   cd apps/mobile
   npx eas-cli@28.2.0 channel:protect production
   npx eas-cli@28.2.0 channel:protect preview
   ```
   From now on only the production robot and the owner can publish, republish, roll back, edit or delete these channels (the rollback commands above still work for the owner).
7. **Delete the repository copy, then revoke its token in Expo** (both done on 2026-12-11), only after steps 4 and 5 passed. Deleting it from GitHub doesn't revoke it, and any branch could read it until now:
   ```bash
   gh secret delete EXPO_TOKEN
   gh secret list    # none of the secrets the workflows use is left; look into any other entry
   ```
   Then, on the same Access tokens page (or at `https://expo.dev/settings/access-tokens` if it was a personal token), delete the token that `EXPO_TOKEN` held. The contract change that followed (QM-139) removed the `|| secrets.EXPO_TOKEN` fallbacks from the two workflows, and the guard test now fails if any workflow names `EXPO_TOKEN`.
8. **Verify**, now that only the environment tokens exist:
   - Dev: run the `dev` update from step 4 again; it must publish without approval.
   - Production: the next release's over-the-air update (`mobile-eas-update.yml` from its tag to `production`, approved once), or the build from step 5 again from that tag. A run that fails with "No Expo token. Set EXPO_PRODUCTION_TOKEN …" means step 2 was missed; a run from a tag older than the merge fails on the old workflow's "EXPO_TOKEN secret is not set" (step 3).

**Re-running a `preview` or `production` update.** Use **Re-run all jobs**: it asks for approval again. Re-running only `publish-release`, or only the failed jobs, skips the publish, because its approval came from an earlier attempt and `production-release` has no reviewer of its own.

If a token may have leaked, delete it in Expo, create a new one for the same robot, and `gh secret set` it in its environment.

## 3c. Minimum app version: "Update required" (`QM-116`)

The phone app sends its version (`X-App-Version`, the `app.json` version of the code it is running, over-the-air update included) and platform (`X-App-Platform`) on every API call. When the API's `MIN_APP_VERSION` is set, an older phone app gets `426 APP_UPDATE_REQUIRED` and covers every screen with **Update required**, with **Get the latest version** and **Try again**. The visitor's ticket and sign-in are kept. The web app never sends a version and is never refused. Design and reasons: [ADR-004](../02-architecture/ADR-004-Over-The-Air-Updates.md), [ADR-005](../02-architecture/ADR-005-Minimum-App-Version.md).

**Settings** (API service, Environment; all optional, read on every request):

| Variable | Value | Effect |
| --- | --- | --- |
| `MIN_APP_VERSION` | `X.Y.Z`, e.g. `0.9.0` | Phone apps reporting an older version are told to update. Unset or blank: nobody is. A value that isn't `X.Y.Z` is ignored and logged (`[app-version] MIN_APP_VERSION ... is not X.Y.Z`). |
| `BLOCK_UNVERSIONED_APPS` | `true` | Also tells apps that report no version to update: builds from before QM-116, and any script or `curl` without an `Origin` header. Unset (default): they keep working. Needs `MIN_APP_VERSION`. |
| `APP_UPDATE_URL` | an `https://` link | Where **Get the latest version** leads. Unset: `WEB_APP_URL`, the web app, where the visitor can carry on signed in. There is no Play listing yet; set this to it once there is one, or to wherever the current APK is offered. |

Always reachable, whatever the settings: `/api/v1/health*` (wake-up ping, Render's health check, monitoring), `POST /auth/refresh` and `/auth/logout` (so updating never costs the sign-in), and anything from a browser.

**Raising the minimum** (production; the same on dev with the dev API's URL and service):

1. Make sure the release you are about to require has reached phones: it is published over the air to `preview` and `production` (section 3b), and if it has a native change, a new build is available at `APP_UPDATE_URL`. A phone below the minimum that can't get that release is stuck on the "Update required" screen.
2. Set the variable as in "Changing a production environment variable" (section 3): note the running commit from `/api/v1/health`, edit `MIN_APP_VERSION` (and `APP_UPDATE_URL` if needed) in the dashboard with **Save only**, then `render deploys create <service id> --commit <that commit> --wait`. No code deploy and no app release.
3. Check it, with the API URL of the environment:

   ```bash
   API=https://queue-manager-api-q4co.onrender.com/api/v1
   # Below the minimum: 426 and APP_UPDATE_REQUIRED
   curl -s -w '\n%{http_code}\n' -H 'X-App-Version: 0.0.1' -H 'X-App-Platform: android' "$API/locations"
   # At the minimum (put its value): not 426
   curl -s -o /dev/null -w '%{http_code}\n' -H 'X-App-Version: <MIN_APP_VERSION>' -H 'X-App-Platform: android' "$API/locations"
   # The web app: never 426
   curl -s -o /dev/null -w '%{http_code}\n' -H 'Origin: https://queue-manager-web-q4co.onrender.com' "$API/locations"
   ```

**Apps too old to report a version** (builds from before QM-116, including every `0.8.0` build, which also has no over-the-air updates). They keep working by default. To stop them, set `BLOCK_UNVERSIONED_APPS=true` the same way (step 2). Do it only when the change you are making breaks them anyway: they can't show the "Update required" screen, so they get `426` on every call except health, refresh and logout, and show either the API's message ("This version of Queue Manager is no longer supported. Update the app to carry on.") or their usual error. Their stored sign-in keeps working after the visitor installs the new build over the old one; uninstalling first means signing in again. Tickets live on the server and are never lost. Remove the variable to let them back in.

**Turning it off:** delete `MIN_APP_VERSION` (step 2). Phones showing the screen recover on **Try again** or their next launch.

**Device check** after setting a minimum above a test phone's version: open the app and sign in (or open it signed in with a ticket). Every screen is replaced by "Update required"; **Get the latest version** opens `APP_UPDATE_URL`; **Try again** brings the screen back while the minimum still applies. Lower the minimum (or install the new build over the old one): **Try again** or a relaunch returns to the same account with the same ticket.

## 3d. Clinic review: approving clinics (`QM-81`)

New clinics are hidden from visitors until the founder approves them ([ADR-007](../02-architecture/ADR-007-Clinic-Review.md)). There is no admin screen and no API route for it: the founder runs `apps/api/scripts/review-clinics.ts` from their own machine. **Only the founder runs it against production, and only the founder holds the production `DATABASE_URL`.** Agents never do, never ask for it, and never run the script against the dev or production database.

**Founder email.** Set `FOUNDER_REVIEW_EMAIL` on the production API (as in "Changing a production environment variable", section 3: **Save only**, then `render deploys create <service id> --commit <running commit> --wait`). It needs Resend configured (`RESEND_API_KEY`, `EMAIL_FROM`; section "Password reset email"). Unset, nothing is sent and the API logs `[founder-review] ... outcome=NOT_CONFIGURED`; the script's `list` still shows everything. The email says "a new clinic is waiting for review" after a clinic owner confirms their sign-up, and "an approved clinic added or changed a location" when one adds a location or changes a location's name, address or time zone. Each kind has its own budget (new clinics 10 an hour and 30 a day; location changes 10 an hour and 30 a day, at most 3 an hour and 10 a day per clinic). Past a budget, the email is dropped and logged `RATE_LIMITED`, which is why `list` is the record.

**Running it** (from a checkout of the release that is live, after `npm install`; `DATABASE_URL` given on the command line for this command only, from your password manager; no `.env` file is read):

```bash
cd apps/api
DATABASE_URL='<production URL>' npm run review-clinics -- list                    # clinics waiting, then location changes of approved clinics in the last 7 days
DATABASE_URL='<production URL>' npm run review-clinics -- list --status=ALL --since=2026-12-01
DATABASE_URL='<production URL>' npm run review-clinics -- approve <orgId>          # dry run: shows the change and every location visitors will see
DATABASE_URL='<production URL>' npm run review-clinics -- approve <orgId> --apply  # asks you to type the clinic's id or name back
DATABASE_URL='<production URL>' npm run review-clinics -- reject <orgId> --reason=INCOMPLETE_DETAILS --note="Add the clinic's street address." --apply
DATABASE_URL='<production URL>' npm run review-clinics -- suspend <orgId> --reason=IMPERSONATION --apply   # shows today's active tickets first
```

- The first line printed is `Database: host=... name=...`: check it is the database you mean. The URL itself is never printed. Put a space before the command (with `HISTCONTROL=ignorespace`) so the URL stays out of your shell history.
- It refuses when `DATABASE_URL` isn't given and when `CI` or `GITHUB_ACTIONS` is set. The exceptions are two dev-only workflows from `main`, the one below (QM-132) and the web e2e suite (QM-142, section "Web e2e suite on dev"), and they hold only against the dev database. Leave `REVIEW_TARGET` unset on your machine: the script refuses it outside GitHub Actions, and so refuses `--confirm`.
- `approve` moves `PENDING`, `REJECTED` or `SUSPENDED` to `APPROVED`; `reject` moves `PENDING` to `REJECTED`; `suspend` moves `APPROVED` to `SUSPENDED`. Reason codes: `NOT_A_CLINIC`, `IMPERSONATION`, `INCOMPLETE_DETAILS`, `DUPLICATE`, `POLICY_VIOLATION`, `OTHER`. The owner sees the reason and the note (at most 500 characters) on their Clinic tab; the note isn't written to the audit log.
- Each change is conditional on the status the script showed: if someone changed it meanwhile, nothing is written and it exits non-zero. Each change writes one `ORG_APPROVED` / `ORG_REJECTED` / `ORG_SUSPENDED` audit row in the same transaction.
- Approval takes effect at once: the clinic appears in the visitor list and can be joined. A suspension hides it at once for new requests; visitors' open live streams keep receiving counts until they reconnect (accepted risk, ADR-007).

### Approving a clinic on dev (`QM-132`)

Clinics signed up on dev are pending too; the seeded demo clinics are approved. QA, people and agents, approve, reject or suspend a dev clinic with the **Review a dev clinic** workflow (`.github/workflows/dev-review-clinics.yml`). Nobody needs a database credential: the workflow reads the `DEV_DATABASE_URL` secret itself, and nothing else.

```bash
gh workflow run dev-review-clinics.yml --ref main -f action=list                                   # dev clinics in every status, by id
gh workflow run dev-review-clinics.yml --ref main -f action=approve -f orgId=<id>                   # dry run: shows the change
gh workflow run dev-review-clinics.yml --ref main -f action=approve -f orgId=<id> -f apply=true     # approves it
gh workflow run dev-review-clinics.yml --ref main -f action=reject  -f orgId=<id> -f reasonCode=INCOMPLETE_DETAILS -f apply=true
gh workflow run dev-review-clinics.yml --ref main -f action=suspend -f orgId=<id> -f reasonCode=POLICY_VIOLATION -f apply=true
gh run list --workflow=dev-review-clinics.yml --limit 1        # then: gh run view <run id> --log
```

Or from the Actions tab: **Review a dev clinic** → **Run workflow** on `main`.

- **Inputs:** `action` is `list`, `approve`, `reject` or `suspend`. `orgId` is a clinic id from `list` (`c` and 24 lowercase letters or digits); `list` takes none. `reasonCode` is `none` for `list` and `approve`, and one of the reason codes above for `reject` and `suspend`. `apply` is unticked by default: a dry run that changes nothing. Inputs are checked before anything is installed; a wrong one fails the run.
- **No note:** the workflow can't set the note to the owner. The owner sees the reason code alone.
- **The dispatch is the confirmation:** with `apply`, the workflow passes the clinic id to the script again as `--confirm=<id>` in place of typing it back. The script honours `--confirm` only in this workflow and in the e2e workflow (`e2e-dev.yml`, which approves and then suspends only the clinic its own run signed up), each from `main` (`GITHUB_WORKFLOW_REF`).
- **The log is public** (this repository is public), so it shows **ids only**: clinic and location ids, statuses, reason codes, counts, created and reviewed times, time zones, and for location changes the location, the kind of change and when. No clinic or location name, address, category or owner email, not even shortened, and no old or new values. Neither the database's host nor its name is printed (the line says `Database: the dev database (fingerprint matched)`), and never the URL.
- **Finding your clinic:** `list` can't show names, so identify the clinic by its id. Sign up as the clinic owner on dev, sign in, and read `organizationId` from `GET /api/v1/auth/me` (the owner's own profile); its `organizationReviewStatus` shows the result after the run.
- **Audit:** each change writes the usual audit row, with `by: "dev-workflow"` instead of `review-clinics` (`by: "e2e-workflow"` from the e2e suite).
- **One at a time:** runs queue behind each other and are never cancelled midway. GitHub keeps only the newest waiting run, so dispatching a third while one runs and one waits cancels the waiting one; check each run's result.
- **Demo clinics:** each dev deploy runs the dev seed, which sets the seeded demo clinics back to `APPROVED`. A suspension of a demo clinic lasts until the next deploy; test suspensions on a clinic you signed up.

**How it stays on dev.** The script refuses under CI except with `REVIEW_TARGET=dev`, which only this workflow and `e2e-dev.yml` set, under GitHub Actions, from one of those two workflow files on `main` (`GITHUB_WORKFLOW_REF`; a guard rail against accidents, since code in the same job could set these variables, not a boundary: the `dev` environment is), and only when the URL's fingerprint equals the repository variable `DEV_DATABASE_SHA256`. The fingerprint is the SHA-256 (hex) of the host lowercased, `/`, and the database name, both **as pg resolves them** from the URL (with `pg-connection-string`, the parser pg itself uses), and the script connects with that same URL. pg lets query parameters override the URL (`?host=` connects elsewhere), so in this workflow the URL may carry only `sslmode`, `channel_binding`, `sslnegotiation`, `connect_timeout`, `application_name` and `schema`; any other (`host`, `hostaddr`, `port`, `database`, `dbname`, `user`, `service`, `options`, ...) is refused before it is parsed. Dev and production may share a Neon project (and so a host), which is why the name counts too. A production URL pasted into `DEV_DATABASE_URL` by mistake is refused before the script connects. It is a hash rather than the host because GitHub prints variables unmasked in the public log; the hash doesn't show the host. The workflow names no other secret, and only the `dev` environment (a test checks the file). The production `DATABASE_URL` is a secret of the `production-release` environment, which only version tags can use (QM-134), so once its repository copy is deleted GitHub would not give it to this job even if the file named it. "Only from `main`": the job's `if` alone guards only against mistakes, since a dispatch on another branch runs that branch's copy of the file. The `dev` environment allows only `main`, so once the repository copy of `DEV_DATABASE_URL` is deleted (QM-134), GitHub gives a run from any other branch no database URL at all.

**One-time setup (owner):** compute the fingerprint from the dev URL with the script's own parser, so it is exactly what the workflow checks. It prints only the 64-character hash, never the URL, and doesn't connect. From a checkout after `npm install`, with the dev URL from your password manager (the leading space keeps it out of shell history with `HISTCONTROL=ignorespace`):

```bash
 DATABASE_URL='<the value of DEV_DATABASE_URL>' npm run --silent review-clinics --workspace=@qm/api -- fingerprint
gh variable set DEV_DATABASE_SHA256 --body '<the 64 hex characters it printed>'
```

It refuses a URL with a query parameter the workflow would refuse.

Change it whenever `DEV_DATABASE_URL` moves to another database. Until it is set, or when it doesn't match, the workflow fails without touching the database.

### Web e2e suite on dev (`QM-142`)

`.github/workflows/e2e-dev.yml` runs the Playwright suite in `e2e/` against dev after each successful **Migrate & Deploy** run for a push to `main` whose `dev` job deployed its commit (QM-171: a run whose `dev` job skipped a superseded commit runs no suite and sets no status; the suite waits, at most 10 minutes, until the dev API and web app each serve the deployed commit or a newer one that contains it, and also marks the commits dev served when both contain the deployed one and have no **E2E (dev)** status of their own), after each push to `main` that changes `apps/mobile/**`, `e2e/**` or the workflow but none of **Migrate & Deploy**'s paths (QM-154: it first waits, at most 15 minutes, for the dev web app's `/version.json` to report the commit; a push that also changes an API path is left to the run after the deploy, so no commit is tested twice), and on `gh workflow run e2e-dev.yml --ref main`. A failure marks the tested commit with a red **E2E (dev)** status. What it covers, how to read a failure and how to re-run: [e2e/README.md](../../e2e/README.md).

- **Secrets:** job `e2e`, environment `dev`: `DEV_SEED_DEMO_PASSWORD` (the demo accounts' password) and `DEV_DATABASE_URL`, each only in the steps that need it, plus the variable `DEV_DATABASE_SHA256`. The suite passes the database URL, as `DATABASE_URL`, only to two child processes of its clinic sign-up spec: `apps/api/scripts/e2e-signup-link.ts`, which gives the run's own waiting sign-up a new confirmation link (only for a `delivered+qm-e2e-...@resend.dev` address and the run's password; it refuses outside `e2e-dev.yml` on `main` or with a URL whose fingerprint isn't dev's), and `review-clinics` (approve, then suspend, the clinic whose owner the run just signed up, after checking it is `PENDING`). Their output is never printed; the URL's host, user, password and database name, and the run's own sign-up password, are masked in the log before the suite starts. The `report` job, which marks the commit, names no secret and has only `statuses: write`. `workflowSecrets.test.ts` checks all of this.
- **Why the database, and not the email:** the confirmation link is only in the email. A Resend key that can read emails reads every email of the account, production's included, and can create keys, so none goes into CI. People and agents still never use a dev database URL (QA skill); this job is the one automated exception, beside the review workflow above.
- **Accepted risks** (security review of QM-142):
  1. `DEV_DATABASE_URL` and the demo password share the Playwright process with `@playwright/test`, its dependencies and the Chromium it downloads: more third-party code than the dev deploy job runs. The impact is limited to dev (its own database, demo accounts). Playwright is pinned in the lockfile and only Chromium is installed.
  2. Each CI run leaves one clinic owner account and its clinic, named `E2E <run>`, suspended, at a `@resend.dev` address: owners can't delete their own account. No personal data; the rows grow with each run.
  3. Each run sends dev's `FOUNDER_REVIEW_EMAIL` about three emails (a new clinic; locations added to the approved demo clinic), within the budgets above. To stop them reaching a real inbox, set dev's `FOUNDER_REVIEW_EMAIL` to `delivered@resend.dev`.
  4. The artifacts (HTML report, failure screenshots) are public for 7 days, and are uploaded only after `scan-artifacts` finds no password, token or database detail in them. They hold `E2E` and demo data, but a failure screenshot taken at the demo clinic's desk or visitor list may also show queue entries other dev users made there (names testers or strangers typed on the public dev app). The scan checks secrets, not personal data.

## 4. Verify Live Deployment
```bash
curl -sf https://queue-manager-api-q4co.onrender.com/api/v1/health  # live service (Blueprint adds a random suffix)
```
Then execute the multi-role smoke checks in [Staging-Smoke-Test-v0.1.0.md](../05-qa/Staging-Smoke-Test-v0.1.0.md).

## Monitoring and error tracking (`QM-66`)

**Health endpoints**
- `GET /api/v1/health` is liveness. It never touches the database. Render's health check and the deploy workflow use it. It deliberately ignores the database: Neon's free compute sleeps when idle and takes a few seconds to wake, which must not fail a deploy or restart a healthy API.
- `GET /api/v1/health/ready` is readiness. Within 8 seconds (enough for a Neon cold start; database connections also give up after 10 seconds) it checks two things, with two small queries:
  - The database answers. If not: `503 { "status": "unavailable", "db": "unreachable" }`.
  - The database has every migration the running build was shipped with (`QM-106`). If not: `503 { "status": "unavailable", "db": "connected", "schema": "behind" }`. This is what the 2026-12-07 outage was: code newer than the schema.
  - Otherwise `200 { "status": "ok", "db": "connected", "schema": "current" }`.
  - The cause (the connection error, or the names of the missing migrations) goes to Render logs as `[health/ready] ...`, never into the response.
  - How it knows: `next build` records the folder names under `apps/api/prisma/migrations` in the server bundle (`apps/api/next.config.ts`), since the image has no `prisma/` folder. The route compares them with the rows of `_prisma_migrations` that finished and were not rolled back. A build without the list answers 503 with `"schema": "unknown"`.
  - A database that is **ahead** of the code is ready. Every release migrates first and deploys second, so the old code runs against the newer schema for a few minutes; migrations the build does not know are ignored.
  - The production release waits for a 200 here before it deploys the web app (section 3).

**Uptime alerts (UptimeRobot, free)**, with email alerts to the founder's address:

| Monitor | URL | Interval | Why |
| --- | --- | --- | --- |
| API up | `https://queue-manager-api-q4co.onrender.com/api/v1/health` | 5 min | Alerts when the API is down. Also keeps the free Render instance from sleeping (one service running all month fits Render's 750 free hours). |
| Database reachable, schema current | `https://queue-manager-api-q4co.onrender.com/api/v1/health/ready` | **15 min** (was 60) | Alerts when Neon is down or misconfigured, or when the database is behind the code. A check after a quiet period wakes Neon, which is why the timeout is 8 seconds. One slow wake can still send a false alert, so check whether the next check recovers. |

**Why 15 minutes for the readiness monitor (`QM-106`).** At 60 minutes, an outage like 2026-12-07 (nine minutes) ends before the monitor looks, and a longer one runs for up to an hour unnoticed. The limit on going faster is Neon's free plan: 100 compute-hours a month per project, and its compute stays awake for 5 minutes after each query before it sleeps again ([Neon plans](https://neon.com/docs/introduction/plans)). Every check therefore costs about 5 minutes of compute when nobody else is using the database:

| Interval | Neon compute the monitor alone can use in a month (0.25 CU) | Longest unnoticed outage |
| --- | --- | --- |
| 60 min | about 15 of the 100 compute-hours | 60 min |
| 30 min | about 30 | 30 min |
| **15 min** | about 61 | 15 min |
| 5 min | about 182: the database never sleeps, and the allowance runs out around day 17, which suspends the database | 5 min |

These are upper bounds: while people are using the app the database is awake anyway. Set 15 minutes, look at Neon's compute usage after the first week, and go to 30 if the month would not fit. On a paid Neon plan, use 5 minutes.

The monitor is the second line. A schema that is behind the code can only begin with a deploy, and both ways of deploying now check for it at once: the release waits for `/health/ready`, and the environment-variable procedure in section 3 ends with the same check. After any manual deploy, run that check yourself.

**Error tracking (Sentry, free Developer plan)**
- Set `SENTRY_DSN` on the Render API service. Leave it unset to send nothing.
- To prove errors arrive after a deploy, set `SENTRY_TEST_TOKEN` on the service to a random value of at least 32 characters (shorter counts as not set; `openssl rand -hex 24` gives one) and call `curl -X POST -H "x-sentry-test-token: <value>" <api>/api/v1/health/error-test`. It answers 500 and an issue titled `Sentry test error <time>` appears in Sentry within about a minute. Without the setting, or with a wrong value, the route answers 404. Remove the setting once the check is done: anyone holding the value could use up the Sentry plan's monthly error quota by calling the route in a loop. The header is never sent to Sentry (see below).
- What is reported: unhandled errors in route handlers, through Next.js `onRequestError`, tagged with the deployed commit as the release.
- What is never reported:
  - request bodies, headers, cookies, query strings (also stripped from the Next.js request-path context) and `extra` data; only method and path are kept;
  - users and breadcrumbs;
  - emails and phone numbers (9 or more digits) in error text and log messages (and log message parameters), which are redacted (`apps/api/src/lib/observability/sentry.ts`), as are credentials (`QM-160`): the credentials in a URL (everything up to the URL's last `@` goes, failing closed whatever a password holds, and only `scheme://[redacted]@host:port` is kept; a URL with an `@` elsewhere, such as an email in its query, shows the host after that `@` instead, an inferred host the marker flags), the value of a secret-named field (`password=`, `token=`, `api_key:`, `otp_code=`, their JSON forms, escaped JSON, objects and lists, `=>` maps, quoted or not; an `Authorization:` or `Cookie:` value to the end of its line), the value after `Bearer` (and after `Basic` or `Token` when it doesn't read as a word), and token-like runs of 20 or more characters (letters with digits, or random-looking mixed case; this also hides UUIDs and commit hashes, but not the database's cuid ids). Log message parameters that are objects become `[value]`, and the query string is cut from the transaction name. Error text is cut to 4096 characters at a whitespace, dropping a word the cut would split, and marked `[truncated]`. Known limits, accepted: an unquoted value ends at whitespace or `&` (`password=two words` keeps `words`); an unlabelled secret under 20 characters, or one with no `:` or `=` after its name, stays; credentials without `://` are left to the email check, and non-ASCII digits and email addresses aren't recognised. A Prisma error is cut to its first and last line only when it reaches Sentry as a Prisma error, so code must not copy one's message into a new Error.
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
    - Production: the next version-tag deploy uploads by itself. To upload for the commit already running, run `render deploys create <service id> --commit <the commit /health reports> --clear-cache --wait` from the Render CLI, which rebuilds exactly that commit. (A dashboard deploy now builds the head of `production`, the last release, and no longer the head of `main`: see "The `production` branch" in section 3.)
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

## Database backups (`QM-79`)

Neon's free plan keeps about a day of history and nothing outside Neon. Every night a copy of the production database is also kept in a Backblaze B2 bucket (through B2's S3-compatible API), encrypted so that only the owner can read it.

**What runs, and when**
- `.github/workflows/db-backup.yml` runs at 20:30 UTC (02:00 IST) every day, and from **Actions → Database backup → Run workflow** at any time. Runs never overlap and are never cancelled.
- It runs `.github/scripts/db-backup.sh`, which:
  1. Reads the server's major version (`SHOW server_version_num`) and installs `pg_dump` of exactly that major from the PostgreSQL apt repository (PGDG). A `pg_dump` older than the server refuses to run, and the runner's own is whatever Ubuntu ships.
  2. Runs `pg_dump -Fc --no-owner --no-privileges` against Neon's **direct** host (the pooler cannot serve `pg_dump`), then checks with `pg_restore --list` that the archive reads and holds `_prisma_migrations` data.
  3. Encrypts it with `age` to the owner's public key and shreds the plaintext. The job installs age v1.4.0 from its GitHub release, pinned by SHA-256: Ubuntu's own age (1.1) cannot encrypt to the post-quantum keys (`age1pq…`, added in age 1.3) that `age-keygen` makes by default since 1.4. The restore drill needs age 1.3 or newer for the same reason. To update age, change `AGE_VERSION` and `AGE_SHA256` in the script (the digest is on the release asset).
  4. Uploads it as `prod/YYYY/MM/qm-prod-YYYYMMDDTHHMMSSZ-pg<major>.dump.age`, with the file's sha256, the Postgres major and the commit as object metadata, then reads the object back and fails unless its size and sha256 match.
  5. Pings the heartbeat URL, if one is set.
- The log shows only the object key, its size and sha256. No connection string or key is printed.
- The secrets and variables are in the `production-backup` environment, not `production`: `production` only allows version tags and waits for approval, so a schedule could never use it. `production-backup` allows `main` only and has no reviewers.

**Retention**
- A B2 lifecycle rule hides objects under `prod/` 30 days after upload and deletes them a day later, so about 30 nightly backups exist at any time.
- Object Lock, in Compliance mode with a 30-day default retention, keeps every backup for 30 days. Nobody can delete or overwrite one earlier, including someone holding the upload key or the account owner. A stolen key cannot destroy backups already stored. It can still hide the newest objects (the data stays, under the lock), and if the key can change bucket retention it could stop future uploads being locked, so after a suspected leak delete the key in B2, check the bucket's Object Lock setting and make a new key. (Object Lock can only be turned on when the bucket is created.)
- Storage is well inside B2's free 10 GB while the dump is small. Check the bucket size in the dashboard now and then.

**Keys**
- Backups are encrypted to an age public key (`BACKUP_AGE_RECIPIENT`). The matching private key exists only offline: on the owner's machine (`~/.config/qm/backup-age.key`, mode 600) and in one offline copy (a password manager entry or a printed copy in a safe place).
- The private key is never put in GitHub, Render, B2, a chat or an agent session. **If it is lost, every backup is unreadable.** If it may have leaked, generate a new pair, replace `BACKUP_AGE_RECIPIENT`, and treat the backups made under the old key as exposed (they expire within 31 days).
- B2 application keys: the workflow's key has Read and Write on this bucket only. The restore drill uses a separate Read Only key, same bucket, kept on the owner's machine. Never use the account's master application key: it reaches every bucket, and B2's S3 API does not accept it anyway.

**Alerting**
- A failed run emails the owner (GitHub's default notification for failed scheduled workflows; check Settings → Notifications → Actions on the owner's account).
- A run that never happens sends nothing. GitHub disables scheduled workflows in a public repository after 60 days without repository activity, and can delay or drop scheduled runs under load. The optional heartbeat catches this: a healthchecks.io check that expects a ping every day alerts when one does not arrive. If it alerts, look at the Actions tab; re-enable the workflow if GitHub disabled it.
- A failed ping does not fail the run (the backup is already uploaded); it shows as a warning, and healthchecks.io alerts once the grace period passes.

**Monthly restore drill**
A backup that has never been restored is not known to work. Once a month, on the owner's machine (needs Docker, `aws` CLI v2 and `age`: `brew install awscli age`):

```bash
export BACKUP_S3_ENDPOINT=https://s3.<region>.backblazeb2.com BACKUP_S3_BUCKET=<bucket>
read -rs BACKUP_S3_ACCESS_KEY_ID && export BACKUP_S3_ACCESS_KEY_ID          # the Read Only key's keyID
read -rs BACKUP_S3_SECRET_ACCESS_KEY && export BACKUP_S3_SECRET_ACCESS_KEY  # its applicationKey
.github/scripts/db-restore-drill.sh                            # or pass a key, e.g. prod/2026/12/qm-prod-...-pg17.dump.age
```

It takes the newest object under `prod/`, checks its sha256 against the one recorded at upload, decrypts it with `~/.config/qm/backup-age.key` (or `BACKUP_AGE_KEY_FILE`), restores it into a throwaway `postgres:<major>-alpine` container with `pg_restore --exit-on-error`, and prints the row count of every table and the latest applied migration. Compare those with production (the latest migration should be the newest folder under `apps/api/prisma/migrations` of the last release). The container and every decrypted file are removed when it exits. It refuses to run inside GitHub Actions.

To restore production for real, follow the same steps by hand, but restore into a **new** Neon branch or database (direct connection string) with `pg_restore --no-owner --no-privileges --exit-on-error -d "<direct url>" <file>`, check it, and only then point `DATABASE_URL` at it. Never restore over the live database.

**One-time setup (owner)**
1. **Key pair**, on the owner's machine:
   ```bash
   mkdir -p ~/.config/qm && chmod 700 ~/.config/qm
   age-keygen -o ~/.config/qm/backup-age.key          # age 1.4+ makes a post-quantum key (age1pq...) by default
   age-keygen -y ~/.config/qm/backup-age.key > ~/.config/qm/backup-age.pub
   ```
   Store a second, offline copy of `backup-age.key` now.
2. **B2 bucket**: sign up at backblaze.com for B2 Cloud Storage (the free 10 GB needs no card; the account's region is chosen at sign-up and can't be changed). Buckets → Create a Bucket:
   - name, e.g. `qm-db-backups` (B2 bucket names are global, so add a suffix if it's taken); Files: **Private**; Object Lock: **Enable**.
   - Then on the bucket: Object Lock → default retention **Compliance**, **30 days**.
   - Lifecycle Settings → custom rule: file name prefix `prod/`, hide files **30** days after uploading, delete **1** day after hiding.
   - Note the bucket's **Endpoint**, e.g. `s3.eu-central-003.backblazeb2.com`.
3. **B2 application keys** (Application Keys → Add a New Application Key): one with access to this bucket only and **Read and Write**, for the workflow; one with this bucket only and **Read Only**, for the drill. Each shows its `keyID` and `applicationKey` once; copy them then.
4. **Neon:** in the production project, Connect → turn **Connection pooling off** → copy the connection string. Its host has no `-pooler`, and it must end in `sslmode=require`. A read-only role is enough if you create one; the owner role also works.
5. **Healthchecks.io (optional, free):** create a check with period 1 day and grace 6 hours, with email alerts, and copy its ping URL.
6. **GitHub environment** `production-backup`, deployable from `main` only, no reviewers:
   ```bash
   gh api -X PUT repos/queue-privated-limited/queue-manager/environments/production-backup \
     -F 'deployment_branch_policy[protected_branches]=false' \
     -F 'deployment_branch_policy[custom_branch_policies]=true'
   gh api -X POST repos/queue-privated-limited/queue-manager/environments/production-backup/deployment-branch-policies \
     -f name=main -f type=branch
   ```
7. **Secrets and variables.** `gh secret set` without `--body` asks for the value, so it stays out of shell history. The endpoint and bucket name are variables (not secret, so the log shows them); only they and the public key are passed on the command line:
   ```bash
   # from a clone of this repository
   gh secret set BACKUP_DATABASE_URL --env production-backup     # the direct Neon string from step 4
   gh variable set BACKUP_S3_ENDPOINT --env production-backup --body https://s3.<region>.backblazeb2.com
   gh variable set BACKUP_S3_BUCKET --env production-backup --body qm-db-backups
   gh secret set BACKUP_S3_ACCESS_KEY_ID --env production-backup      # the Read and Write key's keyID
   gh secret set BACKUP_S3_SECRET_ACCESS_KEY --env production-backup  # its applicationKey
   gh secret set BACKUP_AGE_RECIPIENT --env production-backup --body "$(cat ~/.config/qm/backup-age.pub)"
   gh secret set BACKUP_HEARTBEAT_URL --env production-backup    # optional, from step 5
   ```
8. **First run:** Actions → Database backup → Run workflow (on `main`). It must end with `Uploaded s3://<bucket>/prod/...`. Then run the restore drill once, and confirm the heartbeat check turned green.

## Turn alerts: SMS and WhatsApp templates (`QM-129`)

SMS and WhatsApp turn alerts carry fixed copy only: the brand, the token number and, for "your turn is near", how many are ahead. No patient, visitor or location name is ever sent on these channels, because those names are typed freely and would let anyone send their own text from our sender. The copy is in `apps/api/src/lib/notifications/providers.ts` (`buildTextAlertBody`), and its tests pin it word for word. It is GSM-7 and one SMS segment (160 characters or fewer). Twilio isn't live yet; register these before setting the Twilio variables in production.

The three texts (`{t}` is the token number, `{n}` the number ahead, both digits only):

| Template | Sent when | Text |
| --- | --- | --- |
| Approaching | Turn is near, `n` of 1 or more | `Queue Manager: token {t}, your turn is near ({n} ahead). Please head back to the counter.` |
| Next | Turn is near, nobody ahead | `Queue Manager: token {t} is next. Please go to the counter.` |
| Called | The desk calls the ticket | `Queue Manager: token {t}, it's your turn now. Please go to the counter.` |

- **SMS, India (DLT):** register the three texts as content templates on the DLT portal under our principal entity and sender ID (category Service Implicit), with each variable written `{#var#}`, for example `Queue Manager: token {#var#} is next. Please go to the counter.`, and link the sender ID and templates to the Twilio account as Twilio's India guide asks. Operators block SMS whose text doesn't match a registered template, so the registered text must equal the code's copy character for character. Any change to the copy needs new templates first.
- **WhatsApp (Twilio Content templates):** create three templates in Twilio Console → Messaging → Content Template Builder, category **Utility**, with the same texts and the variables written `{{1}}` (token) and `{{2}}` (number ahead, Approaching only), and submit each for WhatsApp approval. The API sends only `ContentSid` and `ContentVariables` (digit strings), never a free-text `Body`. Set each approved template's SID (`HX...`) in Render → `queue-manager-api-q4co` → Environment:
  - `TWILIO_WHATSAPP_CONTENT_SID_APPROACHING`
  - `TWILIO_WHATSAPP_CONTENT_SID_NEXT`
  - `TWILIO_WHATSAPP_CONTENT_SID_CALLED`

  They are declared in `render.yaml` with `sync: false` (values only in the dashboard), passed through by `docker-compose.prod.yml`, and listed in `.env.example` without values. Dev doesn't send SMS or WhatsApp, so `render.dev.yaml` doesn't declare them. With Twilio configured but the SID an alert needs unset, that WhatsApp message isn't sent and is logged `FAILED` with `WHATSAPP_PROVIDER_NOT_CONFIGURED`; SMS and push are unaffected.
- **Push** has no registered template. Its title is fixed apart from the token, and its body is the same sentence after the location's name instead of the brand, with control and invisible format characters removed and at most 60 characters. It never carries the patient's name.
- **Accepted residual risks (QM-129):** a location renamed after the clinic's approval can still appear in a push, which reaches only that clinic's own joined visitors. SMS and WhatsApp no longer name the clinic, so a visitor with tickets at two clinics tells them apart by token number, the app or push. (A number staff type at the desk gets a turn alert only after its holder reads back a desk code, QM-215.)

## Text alert safeguards (`QM-213`)

Part of the go-live checklist QM-72. Every SMS or WhatsApp alert passes `apps/api/src/lib/notifications/textAlertGuard.ts` before the provider is called:

- **One channel per alert.** SMS, unless `TEXT_ALERT_CHANNEL=WHATSAPP`; never both, and no fallback from one to the other. WhatsApp stays off until its templates above are approved and `TWILIO_WHATSAPP_FROM` is set. Switching to WhatsApp also needs the privacy policy (`apps/mobile/src/legal/privacyPolicy.ts`, which now says "one SMS") updated and released first. The app's alert wording follows `alerts.channel` on `GET /auth/me` (QM-222), so it changes with the setting; apps older than QM-222 still say "SMS and WhatsApp".
- **Walk-ins get a text only after a desk code** (QM-215), even with consent: staff type the number, and until the visitor reads back the code nothing proves it is theirs. See "Phone verification".
- **Indian mobiles only:** `+91` then 6 to 9 and nine more digits. Anything else sends nothing. Twilio's Geo Permissions (India only) are the second check; set them in the console.
- **Caps**, counted from `NotificationLog` (so they survive restarts and account deletion) and reserved before the send under advisory locks, so concurrent sends can't overshoot. Set in Render → Environment only to change a default; unset or empty means the default, and a value that isn't a whole number counts as 0 (nothing sent) and is named in the server log:

  | Variable | Default | Counts |
  | --- | --- | --- |
  | `TEXT_ALERT_CAP_TICKET` | 1 | alerts of one kind (Approaching, Called) on one ticket, ever |
  | `TEXT_ALERT_CAP_PHONE_DAY` | 6 | to one number, rolling 24 hours, across accounts |
  | `TEXT_ALERT_CAP_ACCOUNT_DAY` | 6 | for one account's tickets, rolling 24 hours |
  | `TEXT_ALERT_CAP_ORGANIZATION_DAY` | 300 | for one organization's tickets, rolling 24 hours |
  | `TEXT_ALERT_CAP_GLOBAL_DAY` | 1000 | all text alerts, rolling 24 hours |

  Reserved, sent, and failed-after-reaching-Twilio rows count; a send refused as `*_PROVIDER_NOT_CONFIGURED` doesn't. Reaching the global cap sends nothing more that day and raises a Sentry issue, "Global send budget reached" (tags: `budget` = `text-alert`, channel and kind only; once per API process per day). Treat it as an incident: a pumping attack or a bug, never a reason to raise the cap without finding out which.
- **Refusals** write an audit row `NOTIFICATION_SUPPRESSED` with `{ channel, kind, reason }` (`WALK_IN`, a walk-in no desk code confirmed; `CONSENT_WITHDRAWN`, alerts turned off while the text was being prepared, QM-227; `PHONE_NOT_VERIFIED`; `DESTINATION_NOT_ALLOWED`, `TICKET_CAP`, `PHONE_CAP`, `ACCOUNT_CAP`, `ORGANIZATION_CAP`, `GLOBAL_CAP`), never the number. The visitor's notification list shows no row for a refused text.
- **Credentials:** a Twilio **Restricted API Key** limited to Messages and Verify: set `TWILIO_ACCOUNT_SID`, `TWILIO_API_KEY_SID` (`SK...`) and `TWILIO_API_KEY_SECRET` in Render. The account's main Auth Token is never set anywhere, and the API doesn't read `TWILIO_AUTH_TOKEN`. To rotate: create a new key, set both values, deploy, then delete the old key in the console. They are declared in `render.yaml` with `sync: false`, passed through by `docker-compose.prod.yml` and listed in `.env.example`. Removing `TWILIO_AUTH_TOKEN` from `render.yaml` doesn't delete a value already set in the dashboard: before go-live, confirm it is absent from `queue-manager-api-q4co` → Environment, and delete it if it is there.
- **Accepted residual risks (QM-213, recorded on QM-72):** (1) until QM-214's verified phones ship (now built: alerts go only to the account's verified phone and join ignores a typed phone), join accepts any phone, so many accounts with many Indian numbers can use up an organization's 300 or the global 1000 a day; the global cap then blocks every SMS for up to 24 hours (push unaffected, cost bounded). QM-214 must ship before go-live. (2) Until then, a stranger joining with a victim's number on about three tickets uses up that phone's 6 a day. (3) The 48-hour sweep runs after alert dispatches, so a quiet period delays it, and nightly backups keep hashes for about 31 days. (4) Every reservation waits on one global advisory lock while holding a database connection; a burst of dispatches can briefly use up the connection pool (availability only; the caps hold).

## Phone verification (`QM-214`, ADR-008)

Part of the go-live checklist QM-72. Text alerts go only to the account's phone once its holder has read back a one-time code (Twilio Verify). Until `TWILIO_VERIFY_SERVICE_SID` and the API key are set, `POST /auth/phone/verify/start` and `/check` answer `503 PHONE_VERIFICATION_UNAVAILABLE`, `GET /auth/me` answers `alerts.phoneVerification: false`, and the app saves the phone without verifying it as before. Nobody is verified on day one, so SMS starts as people verify.

Owner actions before go-live, in this order:

1. In the Twilio console, create a **Verify service**: 6-digit codes, 10-minute lifetime, Fraud Guard on, and India only in Verify Geo Permissions. Confirm with Twilio that it delivers to Indian numbers without a DLT OTP template of ours, and how it reuses a pending verification for a second start to the same number (ADR-008 open question 1).
2. Grant the Restricted API Key (above) **Verify** permissions as well as Messages. If a Restricted key can't hold them, use a Standard API Key scoped to this project, never the Auth Token.
3. Raise `MIN_APP_VERSION` to the first app version with the verify flow (section 3c), so phone apps that can't verify are asked to update.
4. Set `TWILIO_VERIFY_SERVICE_SID` (`VA...`) on `queue-manager-api-q4co` in Render: **Save only**, then deploy, together with the other Twilio values, no earlier than the queue day after QM-212 is in production.
5. Dev only: set `PHONE_VERIFY_FAKE=1` and a secret 6-digit `PHONE_VERIFY_FAKE_CODE` on the dev API (`render.dev.yaml` declares both with `sync: false`), so e2e suites can complete verification without SMS. The fake opens only beside `SENTRY_ENVIRONMENT=development` and refuses (503, and a Sentry issue "Fake phone verification set beside Twilio") if any `TWILIO_` variable is set. Never set either variable on production; `renderBlueprints.test.ts` fails if `render.yaml` declares them.

Caps, counted from `PhoneVerification` rows (so they survive restarts and account deletion), under the same rules as the text alert caps above (unset or empty: the default; not a whole number: 0):

| Variable | Default | Counts | Answer when reached |
| --- | --- | --- | --- |
| `OTP_CAP_ACCOUNT_HOUR` | 3 | codes one account asks for, rolling hour; also a 60 s resend cooldown | `429` with `retryAfterSeconds` |
| `OTP_CAP_ACCOUNT_DAY` | 5 | codes one account asks for, rolling 24 hours | `429` |
| `OTP_CAP_CHECKS_HOUR` | 10 | code checks by one account, about an hour | `429` |
| `OTP_CAP_DESK_ORGANIZATION_DAY` | 50 | desk codes one organization's staff ask for (QM-215), rolling 24 hours; also 3 per ticket ever, 60 s apart (fixed) | `429` |
| `OTP_CAP_PHONE_DAY` | 5 | codes sent to one number across accounts and desks, rolling 24 hours | `202`, nothing sent |
| `OTP_CAP_GLOBAL_DAY` | 200 | all codes sent, rolling 24 hours | `202`, nothing sent; Sentry "Global send budget reached" with `budget: otp` |

Treat the global report as an incident (ADR-008 residual risk 9): look at the accounts behind the rows, and raise `OTP_CAP_GLOBAL_DAY` for the day only if the traffic is real. Verification is never a sign-in or recovery factor.

**Walk-in desk codes (`QM-215`).** The desk offers a walk-in alerts only when `GET /auth/me` answers `alerts.walkIn: true`, which needs both the SMS sender and the Verify service configured; there is no separate switch. Clinics that aren't approved can't send codes. A busy clinic can reach 50 codes a day: staff then see the wait and call visitors by token number, and the owner can raise `OTP_CAP_DESK_ORGANIZATION_DAY` (it applies to every organization; keep it well under `OTP_CAP_GLOBAL_DAY`, or one clinic can use up everyone's codes). The dev API has the fake Verify provider but no SMS provider, so `alerts.walkIn` is false there and the flow is covered by the database tests, not on dev. **Accepted residual risks:** a code proves that the visitor read it back, not who they are (QM-72 risk 6); staff can send a stranger codes, up to 5 a day to one number and 50 a day per clinic, each audited with the staff member who asked.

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
- **Sign-up depends on it (`QM-112`)**: sign-up emails a confirmation link to the web app's `/verify-email` screen, valid 24 hours, and the account exists only once it is used. Without these settings nobody can finish signing up (the API logs `[register] confirmation email not sent: …`), so check them before releasing QM-112. Check it: sign up on the web app with an address you can read, open the link, enter the password you chose and choose **Confirm my email**, then sign in.
- The link opens the web app (also from a phone), and the reset happens there. The native app has no app links configured. After a successful reset, every other outstanding reset link for the account stops working, and other devices are signed out within 15 minutes (access tokens expire; refresh tokens are revoked at once).
