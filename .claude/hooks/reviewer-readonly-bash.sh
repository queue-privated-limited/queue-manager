#!/usr/bin/env bash
# PreToolUse hook for the read-only reviewer agents (qm-code-reviewer, qm-security-reviewer).
# Claude Code sends the Bash call as JSON on stdin; exit 2 blocks it and shows stderr to the agent.
#
# A guard rail, not a sandbox: it blocks the usual state-changing commands by pattern, so a
# determined command could still get round it, and the parent session's permission mode still
# applies. It fails closed: if jq is missing or the input can't be read, the call is blocked.
# Some read-only commands that merely mention a blocked word (e.g. grep "git push") are blocked too.

block() { echo "Blocked by reviewer-readonly-bash: $1. Reviewers are read-only (AGENTS.md §4)." >&2; exit 2; }

command -v jq >/dev/null 2>&1 || block "jq is not installed, so the command can't be checked"
input=$(cat) || block "can't read the hook input"
cmd=$(printf '%s' "$input" | jq -er '.tool_input.command // ""' 2>/dev/null) || block "can't parse the hook input"

# Treat newlines as command separators.
cmd=$(printf '%s' "$cmd" | tr '\n' ';')

# Start of a command: line start, a separator, a subshell, or after xargs / sudo / env / -exec.
S='(^|[;&|({`]|\$\(|[[:space:]]xargs|[[:space:]]sudo|[[:space:]]env|-exec)[[:space:]]*'
# git's global options before the subcommand, e.g. git -C dir --no-pager.
G='git([[:space:]]+(-C[[:space:]]+[^[:space:]]+|-c[[:space:]]+[^[:space:]]+|--[^[:space:]]+))*[[:space:]]+'
E='([[:space:]]|$|[;&|)])'

check() { # $1 = extended regex, $2 = reason
  if printf '%s' "$cmd" | grep -Eiq -- "$1"; then block "$2"; fi
}

# git: anything that writes the repo, the index, the working tree, refs or config.
check "\b${G}(commit|push|pull|checkout|switch|reset|rebase|merge|cherry-pick|revert|add|rm|mv|stash|tag|clean|restore|apply|am|config|update-ref|update-index|notes|gc|prune|init|clone|submodule)${E}" "git command that changes the repository"
check "\b${G}branch[[:space:]]+([^;&|]*[[:space:]])?-(d|D|m|M|c|C|f)${E}" "git branch delete, rename or copy"
check "\b${G}worktree[[:space:]]+(add|remove|move|prune|lock|unlock|repair)${E}" "git worktree change"
check "\b${G}remote[[:space:]]+(add|remove|rm|rename|set-url|set-head|prune)${E}" "git remote change"

# gh: PR, issue, release, workflow and repository writes; gh api with a write method or a body.
check "\bgh[[:space:]]+pr[[:space:]]+(merge|create|edit|close|reopen|comment|review|ready|lock|unlock|update-branch|checkout)${E}" "gh pr write"
check "\bgh[[:space:]]+issue[[:space:]]+(create|edit|close|reopen|comment|delete|transfer|lock|unlock|pin|unpin|develop)${E}" "gh issue write"
check "\bgh[[:space:]]+(release|secret|variable|label|ruleset|cache)[[:space:]]+(create|edit|delete|upload|set|remove|clone)${E}" "gh repository-settings write"
check "\bgh[[:space:]]+release[[:space:]]" "gh release"
check "\bgh[[:space:]]+workflow[[:space:]]+(run|enable|disable)${E}" "gh workflow write"
check "\bgh[[:space:]]+run[[:space:]]+(rerun|cancel|delete)${E}" "gh run write"
check "\bgh[[:space:]]+repo[[:space:]]+(create|delete|edit|fork|rename|archive|unarchive|sync|set-default)${E}" "gh repo write"
check "\bgh[[:space:]]+api[[:space:]][^;&|]*(-X|--method)[[:space:]=]*['\"]?(POST|PUT|PATCH|DELETE)" "gh api with a write method"
check "\bgh[[:space:]]+api[[:space:]][^;&|]*[[:space:]](-f|-F|--field|--raw-field|--input)([[:space:]=]|$)" "gh api with a request body"

# twg (Jira and Confluence): write verbs.
check "\btwg[[:space:]][^;&|]*[[:space:]](create|update|transition|delete|upload|add|edit|assign|move|remove|set|link)${E}" "twg write"

# Package managers: installing or publishing.
check "\b(npm|npx|pnpm|yarn)[[:space:]]+(install|i|ci|add|publish|uninstall|remove|update|link|unpublish)${E}" "package install or publish"

# File-changing commands.
check "${S}(rm|rmdir|mv|cp|chmod|chown|ln|touch|mkdir|tee|dd|truncate|install|unlink|shred)${E}" "file-changing command"
check "[[:space:]]-delete${E}" "find -delete"
check "\bsed([[:space:]][^;&|]*)?[[:space:]]-[a-z]*i" "sed -i"
check "\bperl([[:space:]][^;&|]*)?[[:space:]]-[a-z]*i" "perl -i"

# Network writes.
check "\b(curl|wget)([[:space:]][^;&|]*)?([[:space:]](-X|--request)[[:space:]=]*['\"]?(POST|PUT|PATCH|DELETE)|[[:space:]](-d|--data[a-z-]*|-T|--upload-file|-F|--form|-o|--output|-O|--post-data|--post-file)([[:space:]=]|$))" "curl or wget write"

# Output redirection to a file. >/dev/null and descriptor duplication (2>&1, >&2) are allowed.
rest=$(printf '%s' "$cmd" | sed -E 's#[0-9]*>>?[[:space:]]*/dev/null##g; s#[0-9]*>&[0-9-]##g; s#&>[[:space:]]*/dev/null##g')
case "$rest" in
  *'>'*) block "output redirection to a file" ;;
esac

exit 0
