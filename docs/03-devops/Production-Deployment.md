# Production Deployment Guide ($0/mo Free Tier)

Queue Manager (`apps/api`) deploys to **Render Free Tier** (Docker runtime, supporting long-lived HTTP & SSE `/api/v1/queue/stream`) backed by **Neon Free Tier PostgreSQL**.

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
2. A `/* → /index.html` rewrite makes deep links like `/login` work, and security headers (`nosniff`, `Referrer-Policy`, `frame-ancestors 'none'`) apply to every path.
3. The site's URL (`https://queue-manager-web-q4co.onrender.com`; Render adds a random suffix) is set in the API's `CORS_ALLOWED_ORIGINS` in `render.yaml`; browsers on any other origin can't call the API.

## 3. Run Migrations & Seed
Add `DATABASE_URL` (and optionally `RENDER_DEPLOY_HOOK_URL`, plus `SEED_DEMO_PASSWORD` if seeding) as GitHub Actions secrets, then run **Actions → Production Migrate & Deploy** (`seed: true` for initial demo data), or run locally:
```bash
DATABASE_URL="postgresql://..." npm run db:deploy --workspace=@qm/api
DATABASE_URL="postgresql://..." SEED_DEMO_PASSWORD="<random-strong-password>" npm run db:seed --workspace=@qm/api
```
> The repo is public, so never seed production with the default `SEED_DEMO_PASSWORD` (`DemoPass123!`) — it would expose working demo `OPERATOR` / `SERVICE_PROVIDER` logins.

## 4. Verify Live Deployment
```bash
curl -sf https://queue-manager-api-q4co.onrender.com/api/v1/health  # live service (Blueprint adds a random suffix)
```
Then execute the multi-role smoke checks in [Staging-Smoke-Test-v0.1.0.md](../05-qa/Staging-Smoke-Test-v0.1.0.md).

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
- The link opens the web app (also from a phone), and the reset happens there. The native app has no app links configured. After a successful reset, every other outstanding reset link for the account stops working, and other devices are signed out within 15 minutes (access tokens expire; refresh tokens are revoked at once).
