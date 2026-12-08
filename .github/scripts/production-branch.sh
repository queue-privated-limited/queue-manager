#!/usr/bin/env bash
# QM-106: the production Render services build the `production` branch, never `main`. Only the
# production job of deploy-migrate.yml moves that branch, to the released commit, after the
# production database is migrated for it. So whatever the Render dashboard rebuilds (a manual
# deploy, an environment variable saved with a deploy, a Blueprint sync), it is released code the
# database already has the schema for.
#
#   production-branch.sh check   before the database is touched: the key works and can write, the
#                                branch exists, and this release only moves it forward
#   production-branch.sh move    after the migration: fast-forward the branch to this commit
#
# Needs GITHUB_SHA, GITHUB_REPOSITORY and PRODUCTION_BRANCH_DEPLOY_KEY, the private half of a
# deploy key with write access. The workflow's own token is not used: GitHub refuses a push from it
# when the commits being added change a file under .github/workflows, which a release often does.
#
# The key can write to the repository, so this script runs in jobs of its own that do nothing else
# (see deploy-migrate.yml). Keep it free of anything but git and ssh: no npm, no downloaded tools.
set -euo pipefail

MODE="${1:-}"
BRANCH="production"
: "${GITHUB_SHA:?GITHUB_SHA is required}" "${GITHUB_REPOSITORY:?GITHUB_REPOSITORY is required}"

if [ -z "${PRODUCTION_BRANCH_DEPLOY_KEY:-}" ]; then
  echo "::error::PRODUCTION_BRANCH_DEPLOY_KEY secret is not set. It is the private key of a deploy key with write access, used to move the ${BRANCH} branch, and belongs in the 'production' environment's secrets (docs/03-devops/Production-Deployment.md, section 3)."
  exit 1
fi

# The key exists on disk only while this script runs.
KEY_DIR="$(mktemp -d)"
trap 'rm -rf "${KEY_DIR}"' EXIT
(umask 077 && printf '%s\n' "${PRODUCTION_BRANCH_DEPLOY_KEY}" | tr -d '\r' > "${KEY_DIR}/key")
# GitHub's published host key (https://api.github.com/meta, "ssh_keys"), pinned so the push can
# only go to GitHub.
printf '%s\n' "github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl" > "${KEY_DIR}/known_hosts"
export GIT_SSH_COMMAND="ssh -i ${KEY_DIR}/key -o IdentitiesOnly=yes -o IdentityAgent=none -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=${KEY_DIR}/known_hosts"
REMOTE="git@github.com:${GITHUB_REPOSITORY}.git"

case "${MODE}" in
  check)
    if ! LISTED="$(git ls-remote "${REMOTE}" "refs/heads/${BRANCH}")"; then
      echo "::error::Could not read ${GITHUB_REPOSITORY} with PRODUCTION_BRANCH_DEPLOY_KEY. Check that the secret holds the whole private key and that its public half is a deploy key of this repository."
      exit 1
    fi
    CURRENT="$(printf '%s' "${LISTED}" | cut -f1)"
    if [ -z "${CURRENT}" ]; then
      echo "::error::The ${BRANCH} branch does not exist. Create it at the commit production runs before releasing (docs/03-devops/Production-Deployment.md, section 3)."
      exit 1
    fi
    git fetch --quiet "${REMOTE}" "refs/heads/${BRANCH}"
    if ! git merge-base --is-ancestor "${CURRENT}" "${GITHUB_SHA}"; then
      echo "::error::The ${BRANCH} branch is at ${CURRENT}, which is not an ancestor of ${GITHUB_SHA}. A release only moves it forward; roll back with Render or a revert, not an older tag."
      exit 1
    fi
    # A dry run sends nothing, but it opens the write connection, which GitHub refuses for a
    # read-only deploy key, so that mistake is found before the database is migrated. A branch
    # ruleset that blocks the key is only seen by the real push in `move`.
    if ! git push --dry-run --quiet "${REMOTE}" "${GITHUB_SHA}:refs/heads/${BRANCH}"; then
      echo "::error::PRODUCTION_BRANCH_DEPLOY_KEY cannot push to ${GITHUB_REPOSITORY}. The deploy key needs 'Allow write access'."
      exit 1
    fi
    echo "The ${BRANCH} branch is at ${CURRENT}; this release moves it forward to ${GITHUB_SHA}."
    ;;
  move)
    # No force: a push that is not a fast-forward is refused, and the release stops before deploying.
    if ! git push "${REMOTE}" "${GITHUB_SHA}:refs/heads/${BRANCH}"; then
      echo "::error::Could not move the ${BRANCH} branch to ${GITHUB_SHA}. The database is migrated and nothing was deployed: the previous version is still serving. Fix the cause (deploy key, branch ruleset), then re-run the failed jobs."
      exit 1
    fi
    echo "The ${BRANCH} branch now points at ${GITHUB_SHA}."
    ;;
  *)
    echo "usage: production-branch.sh check|move" >&2
    exit 2
    ;;
esac
