#!/usr/bin/env bash
# QM-174: `prisma migrate deploy` takes a session advisory lock (pg_advisory_lock). Neon's `-pooler`
# host is PgBouncer in transaction mode, which can run the lock and its unlock on different server
# connections, leak the lock and time out the next migrate (P1002). So migrations read the unpooled
# URL from DIRECT_DATABASE_URL, and deploy-migrate.yml runs this script first.
#
# Needs DIRECT_DATABASE_URL (the URL to migrate over) and POOLED_DATABASE_URL (the same
# environment's pooled URL, which the app and the seed use). The secret name is the same in `dev`
# and `production-release`, so this also checks that both name the same database: a production URL
# pasted into `dev` (or the reverse) stops here instead of migrating the wrong database.
#
# Fails closed. DIRECT_DATABASE_URL must hold no whitespace (it is checked as `migrate deploy` gets
# it) and be a postgres:// or postgresql:// URL with a host that
# contains no "-pooler", whose query holds only connection options that can't move the connection
# (as review-clinics allows, QM-132), and whose host, user and database equal the pooled URL's with
# "-pooler" taken out of its host, and whose `schema` option (default `public`) equals the pooled
# URL's. It prints only the outcome, never a URL, host, user or database (and never runs with
# tracing on). It masks the host, user and database for the rest of the job, because Prisma prints
# the datasource host and database on every run.
set -euo pipefail
set +x

fail() {
  echo "::error::$1 DIRECT_DATABASE_URL must be this environment's database over Neon's direct host (Connect, connection pooling off: a host without -pooler). See docs/03-devops/Production-Deployment.md, \"Two URLs per database\"." >&2
  exit 1
}

trim() {
  local value="$1"
  value="${value#"${value%%[![:space:]]*}"}"
  printf '%s' "${value%"${value##*[![:space:]]}"}"
}

lower() {
  printf '%s' "$1" | tr '[:upper:]' '[:lower:]'
}

# Splits a postgres URL into PART_HOST, PART_USER, PART_DB, PART_QUERY and PART_SCHEMA (the
# `schema` query option Prisma reads, `public` when absent), or fails naming $2.
parse() {
  local url="$1" label="$2" rest authority userinfo
  case "$(lower "${url}")" in
    postgres://* | postgresql://*) ;;
    *) fail "${label} is not a postgres:// or postgresql:// URL." ;;
  esac
  rest="${url#*://}"
  authority="${rest%%[/?#]*}"
  rest="${rest#"${authority}"}"
  PART_HOST="${authority##*@}"
  PART_HOST="$(lower "${PART_HOST%%:*}")"
  userinfo=""
  case "${authority}" in *@*) userinfo="${authority%@*}" ;; esac
  PART_USER="${userinfo%%:*}"
  PART_DB=""
  case "${rest}" in /*) PART_DB="${rest#/}"; PART_DB="${PART_DB%%[?#]*}" ;; esac
  PART_QUERY=""
  case "${rest}" in *\?*) PART_QUERY="${rest#*\?}"; PART_QUERY="${PART_QUERY%%#*}" ;; esac
  [ -n "${PART_HOST}" ] || fail "${label} names no host."
  # A plain DNS name only: no percent-encoding, IP literal brackets or other characters that could
  # hide "-pooler" from the check below.
  case "${PART_HOST}" in *[!a-z0-9.-]*) fail "${label} has a host that is not a plain DNS name." ;; esac
  [ -n "${PART_DB}" ] || fail "${label} names no database."
  PART_SCHEMA=""
  local params=() param schemas=0
  [ -z "${PART_QUERY}" ] || IFS='&' read -r -a params <<< "${PART_QUERY}"
  for param in ${params[@]+"${params[@]}"}; do
    if [ "$(lower "${param%%=*}")" = "schema" ]; then
      schemas=$((schemas + 1))
      PART_SCHEMA="${param#*=}"
      [ "${param}" != "${PART_SCHEMA}" ] || PART_SCHEMA=""
    fi
  done
  [ "${schemas}" -le 1 ] || fail "${label} names the schema more than once."
  PART_SCHEMA="${PART_SCHEMA:-public}"
}

mask() {
  local value
  for value in "$@"; do
    [ -n "${value}" ] && echo "::add-mask::${value}"
  done
  return 0
}

# The direct URL is checked as `migrate deploy` gets it, untrimmed: any whitespace fails.
DIRECT="${DIRECT_DATABASE_URL:-}"
POOLED="$(trim "${POOLED_DATABASE_URL:-}")"
[ -n "${DIRECT}" ] || fail "DIRECT_DATABASE_URL is not set for this environment."
case "${DIRECT}" in *[[:space:]]*) fail "DIRECT_DATABASE_URL contains whitespace or a line break; set it again without any." ;; esac
[ -n "${POOLED}" ] || fail "The pooled database URL is not set for this environment, so the direct one can't be checked against it."

parse "${DIRECT}" "DIRECT_DATABASE_URL"
DIRECT_HOST="${PART_HOST}" DIRECT_USER="${PART_USER}" DIRECT_DB="${PART_DB}" DIRECT_QUERY="${PART_QUERY}" DIRECT_SCHEMA="${PART_SCHEMA}"
mask "${DIRECT_HOST}" "${DIRECT_USER}" "${DIRECT_DB}"
parse "${POOLED}" "The pooled database URL"
POOLED_HOST="${PART_HOST}" POOLED_USER="${PART_USER}" POOLED_DB="${PART_DB}" POOLED_SCHEMA="${PART_SCHEMA}"
mask "${POOLED_HOST}" "${POOLED_USER}" "${POOLED_DB}"

case "${DIRECT_HOST}" in
  *-pooler*) fail "DIRECT_DATABASE_URL points at a pooled (-pooler) host, which can leak Prisma Migrate's advisory lock." ;;
esac

# Only options that don't change where or how the connection goes. `host`, `hostaddr`, `port`,
# `dbname`, `service`, `pgbouncer` and anything unknown could reach a pooler or another database.
if [ -n "${DIRECT_QUERY}" ]; then
  IFS='&' read -r -a PARAMS <<< "${DIRECT_QUERY}"
  for PARAM in ${PARAMS[@]+"${PARAMS[@]}"}; do
    case "$(lower "${PARAM%%=*}")" in
      sslmode | channel_binding | sslnegotiation | connect_timeout | application_name | schema | "") ;;
      *) fail "DIRECT_DATABASE_URL has a query option this check does not allow (only sslmode, channel_binding, sslnegotiation, connect_timeout, application_name and schema)." ;;
    esac
  done
fi

if [ "${DIRECT_HOST}" != "${POOLED_HOST/-pooler/}" ] || [ "${DIRECT_USER}" != "${POOLED_USER}" ] || [ "${DIRECT_DB}" != "${POOLED_DB}" ] || [ "${DIRECT_SCHEMA}" != "${POOLED_SCHEMA}" ]; then
  fail "DIRECT_DATABASE_URL and this environment's pooled URL name different databases (host, user, database or schema differ)."
fi

echo "DIRECT_DATABASE_URL names a direct (unpooled) host and the same database as this environment's pooled URL."
