#!/usr/bin/env bash
# QM-154, QM-171: does dev serve WANTED? Used by e2e-dev.yml's waits for the dev web app and API.
#
#   bash .github/scripts/serves-commit.sh <wanted> <served>
#
# Exit 0: SERVED is WANTED, or a newer commit that contains it (the compare API's status for
#         WANTED...SERVED is `ahead` or `identical`). Dev deploys only commits on main, so a newer
#         commit it serves is a commit on main.
# Exit 1: it isn't (older, diverged, unrelated, or not a commit id).
# Exit 2: can't tell: the compare call failed three times. Callers ask again on their next poll.
#
# Needs GITHUB_REPOSITORY and GH_TOKEN (contents: read). Prints nothing on success.
set -euo pipefail

WANTED="${1:-}"
SERVED="${2:-}"
# Both are commit ids; SERVED comes from a server, so nothing else reaches the API's path.
[[ "${WANTED}" =~ ^[0-9a-f]{40}$ ]] && [[ "${SERVED}" =~ ^[0-9a-f]{40}$ ]] || exit 1
[ "${SERVED}" != "${WANTED}" ] || exit 0

for attempt in 1 2 3; do
  if STATUS="$(gh api "repos/${GITHUB_REPOSITORY}/compare/${WANTED}...${SERVED}" --jq .status 2>/dev/null)"; then
    case "${STATUS}" in
      ahead | identical) exit 0 ;;
      *) exit 1 ;;
    esac
  fi
  [ "${attempt}" -eq 3 ] || sleep 5
done
echo "::warning::Could not compare ${WANTED} with ${SERVED}; asking again on the next poll." >&2
exit 2
