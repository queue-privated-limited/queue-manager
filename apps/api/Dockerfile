# syntax=docker/dockerfile:1

FROM node:26-alpine AS base
WORKDIR /app

FROM base AS deps
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/package.json
COPY apps/api/package.json apps/api/package.json
COPY apps/mobile/package.json apps/mobile/package.json
COPY e2e/package.json e2e/package.json
RUN npm ci

FROM deps AS builder
COPY packages/shared packages/shared
COPY apps/api apps/api
COPY tsconfig.base.json ./
RUN npm run build --workspace=@qm/shared
RUN npm run db:generate --workspace=@qm/api

# Source maps for Sentry (QM-105). The build uploads them when it is given an upload token, so a
# stack trace in Sentry shows the TypeScript file and line. Without the token the build is the
# same, minus the upload.
# These three are not secret. A Render environment variable of the same name overrides one.
ARG SENTRY_ORG=q-private-limited
ARG SENTRY_PROJECT=queue-manager-api
ARG SENTRY_URL=https://de.sentry.io
# The commit being deployed, which the running API reports as its release. Declaring it before the
# build step is deliberate: every new commit rebuilds and uploads, even a docs-only one.
ARG RENDER_GIT_COMMIT
# The token is a secret mount (on Render: a secret file named SENTRY_AUTH_TOKEN). It exists only
# while this instruction runs and is in no image layer, unlike a build argument.
RUN --mount=type=secret,id=SENTRY_AUTH_TOKEN \
    if [ -s /run/secrets/SENTRY_AUTH_TOKEN ]; then \
      SENTRY_AUTH_TOKEN="$(cat /run/secrets/SENTRY_AUTH_TOKEN)" && export SENTRY_AUTH_TOKEN; \
    fi && \
    npm run build --workspace=@qm/api
# Sentry has the source maps now (or nobody does). The server does not read them, so none ships.
RUN find apps/api/.next/standalone apps/api/.next/static -name '*.map' -delete

FROM base AS runner
ENV NODE_ENV=production
ENV PORT=3000
ENV HOSTNAME=0.0.0.0

RUN addgroup --system --gid 1001 nodejs && \
    adduser --system --uid 1001 nextjs

COPY --from=builder --chown=nextjs:nodejs /app/apps/api/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/apps/api/.next/static ./apps/api/.next/static

USER nextjs
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/api/v1/health >/dev/null 2>&1 || exit 1

CMD ["node", "apps/api/server.js"]
