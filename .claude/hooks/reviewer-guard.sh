#!/usr/bin/env bash
# PreToolUse hook for the read-only reviewer agents (qm-code-reviewer, qm-security-reviewer).
# Claude Code sends the tool call as JSON on stdin; exit 2 blocks it and shows stderr to the agent.
# An allowlist guard rail, not a sandbox: the parent session's permission mode still applies, and
# git's repository and user config are trusted. It fails closed on anything it can't check.
#
# Secret files, for every tool: any path part starting with .env (except exactly .env.example)
# or named settings.local.json, compared case-insensitively (macOS disks ignore case).
#
# Read, Grep, Glob: refused if file_path, path, pattern (Glob) or glob (Grep) names a secret
# file, if a Glob pattern or Grep glob uses [, ? or { or names hidden files, or if the call
# carries a field this script doesn't know. Other searches rely on Grep skipping git-ignored files.
#
# Bash: shell syntax is ruled out rather than parsed.
#  1. Only [A-Za-z0-9._/:=@,+%-] and single spaces, so bash splits the command into exactly
#     the words checked here (no quotes, $, #, ;, |, &, <, >, backticks, globs, newlines).
#  2. The words must start with one of the PREFIXES below.
#  3. Every word starting with - must be one of that prefix's options, spelled exactly (no
#     abbreviations, clustered flags or attached values). Options marked "=" take the next word.
#  4. No word may start with /, contain ../ or name a secret file.
# There is no recursive grep and no git fetch: reviewers search with the Grep tool, which skips
# git-ignored files, and the caller fetches before the review.

GIT_DIFF='--stat --name-only --name-status --oneline -p --no-color --no-ext-diff --no-textconv -- -n='
PREFIXES=(
  "git diff|$GIT_DIFF"
  "git log|$GIT_DIFF"
  "git show|$GIT_DIFF"
  "git status|--short --no-color"
  "git blame|--no-color -- -L="
  "git ls-files|--"
  "git ls-tree|-r --name-only"
  "git rev-parse|--abbrev-ref --short --show-toplevel --verify"
  "git merge-base|--is-ancestor"
  "git grep|-n -i -l -c -E -F -w -h --no-color --no-ext-diff --no-textconv --"
  "gh pr view|--comments --json= -R="
  "gh pr diff|--name-only --color=never -R="
  "gh pr checks|-R="
  "gh pr list|--json= --state= --limit= --search= -R="
  "gh run view|--log-failed --json= --job= -R="
  "gh run list|--json= --limit= --branch= --workflow= -R="
  "gh issue view|--comments --json= -R="
  "twg jira workitem get|--comments --id= -o="
  "twg confluence content get|--body-only --format= -o="
  "cat|-n"
  "head|-n="
  "tail|-n="
  "ls|-l -a"
  "wc|-l -w -c"
  "grep|-n -i -l -c -E -F -w -h"
)
FILE_TOOL_FIELDS=' file_path offset limit pages pattern path glob output_mode type multiline head_limit -i -n -A -B -C context '

set -f  # no glob expansion of values inside this script

block() { echo "Blocked by reviewer-guard: $1. Reviewers are read-only and never read secret files; Bash allows only the read commands listed in .claude/hooks/reviewer-guard.sh, without pipes, quotes or redirection (AGENTS.md §4)." >&2; exit 2; }

is_secret() { # $1 = a path, glob or word
  local lower part
  lower=$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')
  IFS='/:' read -r -a parts <<< "$lower"
  for part in "${parts[@]}"; do
    [[ $part == .env* && $part != .env.example ]] && return 0
    [[ $part == settings.local.json ]] && return 0
  done
  return 1
}

command -v jq >/dev/null 2>&1 || block "jq is not installed, so the call can't be checked"
input=$(cat) || block "can't read the hook input"
tool=$(printf '%s' "$input" | jq -er '.tool_name' 2>/dev/null) || block "can't parse the hook input"

if [[ $tool == Read || $tool == Grep || $tool == Glob ]]; then
  keys=$(printf '%s' "$input" | jq -er '.tool_input | keys[]' 2>/dev/null) || block "can't parse the $tool input"
  for key in $keys; do
    [[ $FILE_TOOL_FIELDS == *" $key "* ]] || block "$tool field $key is not one this guard knows"
  done
  fields='file_path path glob'
  [[ $tool == Glob ]] && fields="$fields pattern"
  for field in $fields; do
    value=$(printf '%s' "$input" | jq -er --arg f "$field" '.tool_input[$f] // "" | strings' 2>/dev/null) || block "$tool $field is not a string"
    is_secret "$value" && block "$tool on a secret file ($field)"
    if [[ $field == pattern || $field == glob ]]; then
      [[ $value == *[\[\?\{]* ]] && block "$tool $field may not use [, ? or {"
      [[ $value == .* || $value == */.* ]] && block "$tool $field may not name hidden files"
    fi
  done
  exit 0
fi
[[ $tool == Bash ]] || block "tool $tool is not checked by this guard"

cmd=$(printf '%s' "$input" | jq -er '.tool_input.command // ""' 2>/dev/null) || block "can't parse the hook input"
[[ $cmd =~ ^[A-Za-z0-9._/:=@,+%-]+(\ [A-Za-z0-9._/:=@,+%-]+)*$ ]] \
  || block "only letters, digits, ._/:=@,+%- and single spaces are allowed (no shell syntax)"
read -r -a words <<< "$cmd"

for word in "${words[@]}"; do
  [[ $word == /* || $word == *../* || $word == .. ]] && block "path outside the repository: $word"
  is_secret "$word" && block "$word is a secret file"
done

for entry in "${PREFIXES[@]}"; do
  prefix=${entry%%|*}
  read -r -a pwords <<< "$prefix"
  n=${#pwords[@]}
  [[ "${words[*]:0:n}" == "$prefix" ]] || continue
  options=" ${entry#*|} "
  i=$n
  while (( i < ${#words[@]} )); do
    w=${words[i]}
    if [[ $w == -* ]]; then
      if [[ $options == *" $w "* ]]; then :
      elif [[ $options == *" $w= "* ]]; then
        (( i + 1 < ${#words[@]} )) || block "$w needs a value"
        [[ ${words[i+1]} == -* ]] && block "$w needs a value, not ${words[i+1]}"
        i=$((i + 1))
      elif [[ $prefix =~ ^git\ (diff|log|show)$ && ( $w =~ ^-U[0-9]+$ || $w =~ ^--format=[A-Za-z%:,]+$ ) ]]; then :
      else block "option $w is not allowed for $prefix"
      fi
    fi
    i=$((i + 1))
  done
  exit 0
done

block "${words[0]} ${words[1]:-} is not on the allowlist"
