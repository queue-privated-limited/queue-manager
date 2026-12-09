#!/usr/bin/env bash
# PreToolUse hook for the read-only reviewer agents (qm-code-reviewer, qm-security-reviewer).
# Claude Code sends the Bash call as JSON on stdin; exit 2 blocks it and shows stderr to the agent.
#
# An allowlist guard rail, not a sandbox. It avoids parsing shell syntax at all:
#  1. The command may contain only [A-Za-z0-9._/:=@,+%-] and single spaces, so there are no
#     quotes, $, #, ;, |, &, <, >, backticks, brackets, globs, backslashes or newlines, and bash
#     splits it into exactly the words this script sees.
#  2. The words must start with one of the PREFIXES below.
#  3. Every word starting with - must be one of that command's options, spelled out exactly
#     (no abbreviations, clustered flags or attached values). Options marked "=" take the next
#     word as their value.
#  4. No word may start with / or contain ../ (nothing outside the repository), or name a .env file.
# Git reads the repository's and the user's own git config, which are trusted.
# Everything else is refused. It fails closed: no jq or unreadable input blocks the call.
# File content, search and listing go through the Read, Grep and Glob tools instead.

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
  "twg jira workitem get|--comments --id= -o= --output-summary="
  "twg confluence page get|--body-only --id= --format= -o= --output-summary="
  "cat|-n"
  "head|-n="
  "tail|-n="
  "ls|-l -a"
  "wc|-l -w -c"
  "grep|-n -r -i -l -c -E -F -w -h -rn -rni -rl -ril"
)

block() { echo "Blocked by reviewer-readonly-bash: $1. Reviewers may run only the read-only commands listed in .claude/hooks/reviewer-readonly-bash.sh, without pipes, quotes or redirection; use Read, Grep and Glob for files (AGENTS.md §4)." >&2; exit 2; }

command -v jq >/dev/null 2>&1 || block "jq is not installed, so the command can't be checked"
input=$(cat) || block "can't read the hook input"
cmd=$(printf '%s' "$input" | jq -er '.tool_input.command // ""' 2>/dev/null) || block "can't parse the hook input"

[[ $cmd =~ ^[A-Za-z0-9._/:=@,+%-]+(\ [A-Za-z0-9._/:=@,+%-]+)*$ ]] \
  || block "only letters, digits, ._/:=@,+%- and single spaces are allowed (no shell syntax)"
read -r -a words <<< "$cmd"

for word in "${words[@]}"; do
  [[ $word == /* || $word == *../* || $word == .. ]] && block "path outside the repository: $word"
  [[ $word =~ (^|/)\.env($|\.) && $word != *.env.example ]] && block "$word may hold secrets"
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
