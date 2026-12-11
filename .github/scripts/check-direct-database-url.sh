#!/usr/bin/env bash
# QM-174: `prisma migrate deploy` takes a session advisory lock (pg_advisory_lock). Neon's `-pooler`
# host is PgBouncer in transaction mode, which can run the lock and its unlock on different server
# connections, leak the lock and time out the next migrate (P1002). So migrations read the unpooled
# URL from DIRECT_DATABASE_URL, and deploy-migrate.yml runs this script first.
#
# Fails closed: an unset or empty value, anything that is not a postgres:// or postgresql:// URL
# with a host, or a host containing "-pooler" stops the job. It prints only the outcome of the
# check, never the URL or the host (and never runs with tracing on).
set -euo pipefail
set +x

URL="${DIRECT_DATABASE_URL:-}"
URL="${URL#"${URL%%[![:space:]]*}"}"
URL="${URL%"${URL##*[![:space:]]}"}"

fail() {
  echo "::error::DIRECT_DATABASE_URL $1 It must be the unpooled Neon URL (Connect, connection pooling off: a host without -pooler). See docs/03-devops/Production-Deployment.md." >&2
  exit 1
}

[ -n "${URL}" ] || fail "is not set for this environment."

case "${URL}" in
  postgres://* | postgresql://*) ;;
  *) fail "is not a postgres:// or postgresql:// URL." ;;
esac

# Authority: after the scheme, up to the first / ? or #. Host: after the last @, before any :port.
AUTHORITY="${URL#*://}"
AUTHORITY="${AUTHORITY%%[/?#]*}"
HOST="${AUTHORITY##*@}"
HOST="${HOST%%:*}"
HOST="$(printf '%s' "${HOST}" | tr '[:upper:]' '[:lower:]')"

[ -n "${HOST}" ] || fail "names no host."

case "${HOST}" in
  *-pooler*) fail "points at a pooled (-pooler) host, which can leak Prisma Migrate's advisory lock." ;;
esac

echo "DIRECT_DATABASE_URL names a direct (unpooled) host."
