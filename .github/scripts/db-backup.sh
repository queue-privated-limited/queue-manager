#!/usr/bin/env bash
# QM-79: dump the production database, encrypt it, and upload it to Backblaze B2, off Neon.
# Run by .github/workflows/db-backup.yml every night; see docs/03-devops/Production-Deployment.md,
# section "Database backups".
#
#   1. Read the server's major version and install the pg_dump of exactly that major from PGDG.
#   2. pg_dump -Fc, and check that pg_restore can read the archive's table of contents.
#   3. Encrypt it with age to a public key. The private key is kept offline: nothing here, in the
#      bucket or in GitHub can decrypt a backup.
#   4. Upload to the bucket under prod/YYYY/MM/, with the sha256 in the object's metadata, and read the
#      object back to check its size and checksum.
#   5. Ping BACKUP_HEARTBEAT_URL, if set, so a run that never happened is noticed too.
#
# Environment (from the `production-backup` environment; the endpoint and bucket are variables,
# the rest secrets):
#   BACKUP_DATABASE_URL   Neon direct (not -pooler) connection string with sslmode=require
#   BACKUP_S3_ENDPOINT    the bucket's S3 endpoint, e.g. https://s3.eu-central-003.backblazeb2.com
#   BACKUP_S3_BUCKET      bucket name
#   BACKUP_S3_ACCESS_KEY_ID, BACKUP_S3_SECRET_ACCESS_KEY  a B2 application key for this bucket only
#   BACKUP_S3_REGION      optional; read from a B2 endpoint
#   BACKUP_AGE_RECIPIENT  age public key (age1...)
#   BACKUP_HEARTBEAT_URL  optional healthchecks.io ping URL
#
# Never `set -x` here and never print a variable above except the endpoint and bucket: the rest are
# credentials.
# The functions are kept small so they can be sourced and tried one at a time; nothing runs
# unless the script is executed.
set -euo pipefail

fail() {
  echo "::error::$*" >&2
  exit 1
}

# The host of a postgres:// URL, without user, password, port, database or query.
url_host() {
  local rest="${1#*://}"
  rest="${rest%%[/?]*}"
  rest="${rest##*@}"
  printf '%s' "${rest%%:*}"
}

check_database_url() {
  local url="$1" host
  case "${url}" in
    postgres://* | postgresql://*) ;;
    *) fail "BACKUP_DATABASE_URL must be a postgres:// or postgresql:// connection string." ;;
  esac
  host="$(url_host "${url}")"
  [ -n "${host}" ] || fail "BACKUP_DATABASE_URL has no host."
  case "${host}" in
    *-pooler*) fail "BACKUP_DATABASE_URL points at Neon's pooler (${host}). pg_dump needs the direct host: in Neon, Connect, turn 'Connection pooling' off and copy that string." ;;
  esac
  case "${url}" in
    *sslmode=require* | *sslmode=verify-ca* | *sslmode=verify-full*) ;;
    *) fail "BACKUP_DATABASE_URL must set sslmode=require (or verify-full)." ;;
  esac
}

# Moves the password out of the connection string into PGPASSWORD, which libpq reads, and sets
# DB_URL to the string without it. Every client then gets DB_URL, so the password never appears in
# a command line (the process list). Python reads the URL from the environment, not from argv.
split_password() {
  PGPASSWORD="$(python3 -c 'import os, urllib.parse as u
print(u.unquote(u.urlsplit(os.environ["BACKUP_DATABASE_URL"]).password or ""), end="")')"
  export PGPASSWORD
  DB_URL="$(python3 -c 'import os, urllib.parse as u
p = u.urlsplit(os.environ["BACKUP_DATABASE_URL"])
cred, _, host = p.netloc.rpartition("@")
user = cred.split(":", 1)[0]
print(u.urlunsplit((p.scheme, (user + "@" if user else "") + host, p.path, p.query, p.fragment)), end="")')"
  [ -n "${DB_URL}" ] || fail "Could not read BACKUP_DATABASE_URL."
}

check_age_recipient() {
  case "$1" in
    age1?*) ;;
    *) fail "BACKUP_AGE_RECIPIENT must be an age public key (it starts with age1). Never put the private key (AGE-SECRET-KEY-...) in GitHub." ;;
  esac
}

check_env() {
  local name
  for name in BACKUP_DATABASE_URL BACKUP_S3_ENDPOINT BACKUP_S3_BUCKET BACKUP_S3_ACCESS_KEY_ID BACKUP_S3_SECRET_ACCESS_KEY BACKUP_AGE_RECIPIENT; do
    [ -n "${!name:-}" ] || fail "${name} is not set. It belongs in the 'production-backup' environment (docs/03-devops/Production-Deployment.md, Database backups)."
  done
  case "${BACKUP_S3_ENDPOINT}" in
    https://*) ;;
    *) fail "BACKUP_S3_ENDPOINT must start with https://, e.g. https://s3.eu-central-003.backblazeb2.com." ;;
  esac
  s3_region > /dev/null
  check_database_url "${BACKUP_DATABASE_URL}"
  split_password
  check_age_recipient "${BACKUP_AGE_RECIPIENT}"
}

# 170005 -> 17. server_version_num is the major times 10000 plus the minor since PostgreSQL 10.
major_from_version_num() {
  case "$1" in
    '' | *[!0-9]*) fail "Unexpected server_version_num '$1'." ;;
  esac
  [ "$1" -ge 100000 ] || fail "PostgreSQL $1 is older than 10; not supported."
  printf '%s' "$(($1 / 10000))"
}

server_major() {
  local num
  if ! command -v psql > /dev/null; then
    sudo apt-get update -qq > /dev/null
    sudo apt-get install -y -qq postgresql-client > /dev/null
  fi
  num="$(psql -XAtq -d "${DB_URL}" -c 'SHOW server_version_num')" \
    || fail "Could not connect to the database with BACKUP_DATABASE_URL."
  major_from_version_num "${num}"
}

# age from its official release, pinned by checksum: Ubuntu 24.04's age (1.1) can't encrypt to the
# post-quantum keys (age1pq..., added in age 1.3) that age-keygen makes by default since 1.4.
AGE_VERSION=v1.4.0
AGE_SHA256=63d2f666efd5456eff86c956449ecb322f2b6eb6c5a5af4714ebb318650867cd

install_age() {
  local tgz="${RUNNER_TEMP:-/tmp}/age.tar.gz"
  curl -fsSL --retry 3 -o "${tgz}" \
    "https://github.com/FiloSottile/age/releases/download/${AGE_VERSION}/age-${AGE_VERSION}-linux-amd64.tar.gz" \
    || fail "Could not download age ${AGE_VERSION}."
  echo "${AGE_SHA256}  ${tgz}" | sha256sum -c --quiet - || fail "age ${AGE_VERSION} download does not match its pinned checksum."
  sudo tar -xzf "${tgz}" -C /usr/local/bin --strip-components=1 --no-same-owner age/age
  rm -f "${tgz}"
  [ "$(/usr/local/bin/age --version)" = "${AGE_VERSION}" ] || fail "Installed age is not ${AGE_VERSION}."
}

# pg_dump refuses a server newer than itself, and the runner's client is whatever Ubuntu ships,
# so install the client of the server's major from the PostgreSQL project's apt repository.
install_tools() {
  local major="$1"
  export DEBIAN_FRONTEND=noninteractive
  install_age
  sudo apt-get update -qq > /dev/null
  sudo apt-get install -y -qq postgresql-common > /dev/null
  sudo /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y > /dev/null
  sudo apt-get install -y -qq "postgresql-client-${major}" > /dev/null
  [ -x "/usr/lib/postgresql/${major}/bin/pg_dump" ] || fail "postgresql-client-${major} did not install pg_dump."
}

# prod/2026/12/qm-prod-20261208T203000Z-pg17.dump.age, from one instant so the parts agree.
object_key() {
  local epoch="$1" major="$2"
  printf 'prod/%s/%s/qm-prod-%s-pg%s.dump.age' \
    "$(date -u -d "@${epoch}" +%Y)" "$(date -u -d "@${epoch}" +%m)" \
    "$(date -u -d "@${epoch}" +%Y%m%dT%H%M%SZ)" "${major}"
}

dump_database() {
  local major="$1" out="$2" bin="/usr/lib/postgresql/$1/bin"
  "${bin}/pg_dump" -Fc --no-owner --no-privileges -f "${out}" -d "${DB_URL}" \
    || fail "pg_dump failed."
  # The archive must be readable and hold the migrations table: proof it is this app's database.
  # No grep -q: it would stop reading early and pipefail would report pg_restore's SIGPIPE.
  "${bin}/pg_restore" --list "${out}" | grep 'TABLE DATA public _prisma_migrations' > /dev/null \
    || fail "The dump has no _prisma_migrations data; it is not the Queue Manager database or the archive is broken."
}

encrypt() {
  local in="$1" out="$2"
  /usr/local/bin/age -r "${BACKUP_AGE_RECIPIENT}" -o "${out}" "${in}" || fail "age encryption failed."
  shred -u "${in}"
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

# The checksum settings stop CLI 2.23+ sending the new default checksums, which S3-compatible
# stores such as B2 don't all accept.
s3() {
  local region
  region="$(s3_region)"
  AWS_ACCESS_KEY_ID="${BACKUP_S3_ACCESS_KEY_ID}" AWS_SECRET_ACCESS_KEY="${BACKUP_S3_SECRET_ACCESS_KEY}" \
    AWS_DEFAULT_REGION="${region}" AWS_REQUEST_CHECKSUM_CALCULATION=when_required \
    AWS_RESPONSE_CHECKSUM_VALIDATION=when_required \
    aws s3api "$@" --endpoint-url "${BACKUP_S3_ENDPOINT}"
}

upload() {
  local file="$1" key="$2" sha="$3" major="$4"
  # Content-MD5 because S3 requires it for uploads to an Object Lock bucket; B2 checks it too.
  s3 put-object --bucket "${BACKUP_S3_BUCKET}" --key "${key}" --body "${file}" \
    --content-md5 "$(openssl md5 -binary "${file}" | base64)" \
    --content-type application/octet-stream \
    --metadata "sha256=${sha},pgmajor=${major},commit=${GITHUB_SHA:-unknown}" > /dev/null \
    || fail "Upload of ${key} to ${BACKUP_S3_BUCKET} failed."
}

verify_upload() {
  local key="$1" size="$2" sha="$3" got
  got="$(s3 head-object --bucket "${BACKUP_S3_BUCKET}" --key "${key}" \
    --query '[ContentLength, Metadata.sha256]' --output text)" \
    || fail "Could not read back ${key} from ${BACKUP_S3_BUCKET}."
  [ "${got}" = "${size}	${sha}" ] \
    || fail "The bucket holds ${key} as '${got}', expected size ${size} and sha256 ${sha}."
}

heartbeat() {
  [ -n "${BACKUP_HEARTBEAT_URL:-}" ] || return 0
  # The backup is already safe; a failed ping only shows up as a late heartbeat.
  curl -fsS --retry 3 --max-time 15 -o /dev/null "${BACKUP_HEARTBEAT_URL}" \
    || echo "::warning::The backup is uploaded but the heartbeat ping failed."
}

main() {
  local major work key dump enc sha size
  check_env
  major="$(server_major)"
  echo "Server is PostgreSQL ${major}."
  install_tools "${major}"

  work="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/qm-backup.XXXXXX")"
  # shellcheck disable=SC2064 # expand now: work is local to main
  trap "find '${work}' -type f -exec shred -u {} + 2> /dev/null; rm -rf '${work}'" EXIT
  chmod 700 "${work}"
  dump="${work}/db.dump"
  enc="${dump}.age"
  key="$(object_key "$(date -u +%s)" "${major}")"

  dump_database "${major}" "${dump}"
  echo "Dumped and checked the archive."
  encrypt "${dump}" "${enc}"
  sha="$(sha256sum "${enc}" | cut -d' ' -f1)"
  size="$(stat -c %s "${enc}")"

  upload "${enc}" "${key}" "${sha}" "${major}"
  verify_upload "${key}" "${size}" "${sha}"
  echo "Uploaded s3://${BACKUP_S3_BUCKET}/${key} (${size} bytes, sha256 ${sha})."
  heartbeat
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  main "$@"
fi
