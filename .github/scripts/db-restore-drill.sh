#!/usr/bin/env bash
# QM-79: prove the newest (or a given) production backup can be restored. Run it on the owner's
# machine once a month, never in GitHub Actions: it needs the age private key, which never leaves
# that machine. See docs/03-devops/Production-Deployment.md, section "Database backups".
#
#   db-restore-drill.sh            restore the newest object under prod/
#   db-restore-drill.sh <key>      restore that object, e.g. prod/2026/12/qm-prod-...-pg17.dump.age
#
# It downloads the object, checks its sha256 against the one recorded at upload, decrypts it,
# restores it into a throwaway postgres:<major>-alpine container with --exit-on-error, and prints
# the row count of every table in public and the latest applied Prisma migration. The container
# and every plaintext file are removed on exit, whatever happens.
#
# Needs: aws (CLI v2), age, docker, and in the environment BACKUP_S3_ENDPOINT, BACKUP_S3_BUCKET and
# a read-only B2 application key for the bucket (BACKUP_S3_ACCESS_KEY_ID, BACKUP_S3_SECRET_ACCESS_KEY). The private key is read from
# BACKUP_AGE_KEY_FILE, default ~/.config/qm/backup-age.key. Nothing touches production.
set -euo pipefail

AGE_KEY_FILE="${BACKUP_AGE_KEY_FILE:-${HOME}/.config/qm/backup-age.key}"
CONTAINER="qm-restore-drill-$$"

fail() {
  echo "error: $*" >&2
  exit 1
}

check_env() {
  local name tool
  [ "${GITHUB_ACTIONS:-}" != "true" ] || fail "The restore drill runs locally only: it needs the backup private key, which must never be in GitHub."
  for name in BACKUP_S3_ENDPOINT BACKUP_S3_BUCKET BACKUP_S3_ACCESS_KEY_ID BACKUP_S3_SECRET_ACCESS_KEY; do
    [ -n "${!name:-}" ] || fail "${name} is not set (use the read-only B2 key)."
  done
  s3_region > /dev/null
  for tool in aws age docker; do
    command -v "${tool}" > /dev/null || fail "${tool} is not installed."
  done
  # Post-quantum identities (AGE-SECRET-KEY-PQ-...) need age 1.3 or newer.
  case "$(age --version)" in
    v0.* | v1.[0-2].* | v1.[0-2]) fail "age $(age --version) is too old for the backup key; install 1.3 or newer (brew upgrade age)." ;;
  esac
  [ -r "${AGE_KEY_FILE}" ] || fail "No age private key at ${AGE_KEY_FILE} (set BACKUP_AGE_KEY_FILE)."
}

# Backblaze B2's S3 endpoint names its region (https://s3.<region>.backblazeb2.com), and requests
# must be signed for that region. Another S3-compatible store can set BACKUP_S3_REGION instead.
s3_region() {
  if [ -n "${BACKUP_S3_REGION:-}" ]; then
    printf '%s' "${BACKUP_S3_REGION}"
    return
  fi
  local host="${BACKUP_S3_ENDPOINT#https://}"
  host="${host%%/*}"
  case "${host}" in
    s3.*.backblazeb2.com) host="${host#s3.}"; printf '%s' "${host%.backblazeb2.com}" ;;
    *) fail "Set BACKUP_S3_REGION: it can't be read from ${BACKUP_S3_ENDPOINT}." ;;
  esac
}

s3() {
  local region
  region="$(s3_region)"
  # Only the B2 key: a profile, session token or region already set in the owner's shell would
  # otherwise be mixed in.
  env -u AWS_PROFILE -u AWS_SESSION_TOKEN -u AWS_REGION AWS_ACCESS_KEY_ID="${BACKUP_S3_ACCESS_KEY_ID}" \
    AWS_SECRET_ACCESS_KEY="${BACKUP_S3_SECRET_ACCESS_KEY}" AWS_DEFAULT_REGION="${region}" AWS_REQUEST_CHECKSUM_CALCULATION=when_required \
    AWS_RESPONSE_CHECKSUM_VALIDATION=when_required \
    aws s3api "$@" --endpoint-url "${BACKUP_S3_ENDPOINT}"
}

# Keys embed a UTC timestamp, so the newest backup is the last key in order.
newest_key() {
  local key
  # The backticks are a JMESPath literal (an empty list when the bucket is empty), not shell.
  # shellcheck disable=SC2016
  key="$(s3 list-objects-v2 --bucket "${BACKUP_S3_BUCKET}" --prefix prod/ \
    --query 'sort_by(Contents || `[]`, &Key)[-1].Key' --output text)"
  [ -n "${key}" ] && [ "${key}" != "None" ] || fail "No backups under prod/ in ${BACKUP_S3_BUCKET}."
  printf '%s' "${key}"
}

sha256_of() {
  if command -v sha256sum > /dev/null; then
    sha256sum "$1" | cut -d' ' -f1
  else
    shasum -a 256 "$1" | cut -d' ' -f1
  fi
}

wait_for_postgres() {
  local i
  for i in $(seq 1 60); do
    # pg_isready is true during the image's init run too; a query on the final server is not.
    if docker exec "${CONTAINER}" psql -U postgres -XAtqc 'SELECT 1' > /dev/null 2>&1; then
      sleep 2
      docker exec "${CONTAINER}" psql -U postgres -XAtqc 'SELECT 1' > /dev/null 2>&1 && return 0
    fi
    sleep 1
  done
  fail "The throwaway postgres container did not start within ${i} seconds."
}

# Rows in every table of public, generic so new models need no change here.
COUNT_SQL="SELECT table_name, (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM %I.%I', table_schema, table_name), false, true, '')))[1]::text::bigint
FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1"
MIGRATION_SQL="SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name DESC LIMIT 1"

drill_psql() {
  docker exec "${CONTAINER}" psql -U postgres -d drill -X -v ON_ERROR_STOP=1 "$@"
}

main() {
  local key work enc dump meta expected major actual
  check_env
  key="${1:-$(newest_key)}"
  echo "Backup: ${key}"

  work="$(mktemp -d)"
  chmod 700 "${work}"
  # shellcheck disable=SC2064 # expand now: work is local to main
  trap "docker rm -f '${CONTAINER}' > /dev/null 2>&1 || true; rm -rf '${work}'" EXIT
  enc="${work}/backup.dump.age"
  dump="${work}/backup.dump"

  meta="$(s3 head-object --bucket "${BACKUP_S3_BUCKET}" --key "${key}" \
    --query '[Metadata.sha256, Metadata.pgmajor]' --output text)" || fail "Could not read ${key} from ${BACKUP_S3_BUCKET}."
  read -r expected major <<< "${meta}"
  case "${major}" in '' | *[!0-9]*) fail "${key} has no pgmajor metadata." ;; esac
  s3 get-object --bucket "${BACKUP_S3_BUCKET}" --key "${key}" "${enc}" > /dev/null
  actual="$(sha256_of "${enc}")"
  [ "${actual}" = "${expected}" ] || fail "sha256 mismatch: downloaded ${actual}, recorded ${expected}."
  echo "Checksum matches (${actual})."

  (umask 077 && age -d -i "${AGE_KEY_FILE}" -o "${dump}" "${enc}") || fail "Could not decrypt with ${AGE_KEY_FILE}."
  rm -f "${enc}"

  docker run -d --name "${CONTAINER}" -e POSTGRES_PASSWORD="drill-$$-${RANDOM}" \
    "postgres:${major}-alpine" > /dev/null
  wait_for_postgres
  docker exec "${CONTAINER}" createdb -U postgres drill
  docker cp "${dump}" "${CONTAINER}:/tmp/backup.dump" > /dev/null
  rm -f "${dump}"
  docker exec "${CONTAINER}" pg_restore -U postgres -d drill --no-owner --no-privileges --exit-on-error /tmp/backup.dump \
    || fail "pg_restore failed: this backup does not restore cleanly."
  echo "Restored into postgres:${major}-alpine."

  echo
  echo "Rows per table:"
  drill_psql -AtF $'\t' -c "${COUNT_SQL}" | awk -F'\t' '{ printf "  %-28s %s\n", $1, $2 }'
  echo
  echo "Latest migration: $(drill_psql -Atc "${MIGRATION_SQL}")"
  echo
  echo "Restore drill passed for ${key}."
}

main "$@"
