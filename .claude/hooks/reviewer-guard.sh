#!/usr/bin/env bash
# PreToolUse hook for the read-only reviewer agents (qm-code-reviewer, qm-security-reviewer).
# Claude Code sends the tool call as JSON on stdin; exit 2 blocks it and shows stderr to the agent.
# An allowlist guard rail, not a sandbox: the parent session's permission mode still applies, and
# git's repository and user config are trusted. It fails closed on anything it can't check.
#
# Secret files, for every tool: any path part starting with .env (except exactly .env.example)
# or named settings.local.json, compared case-insensitively (macOS disks ignore case).
#
# Read, Grep, Glob (paths are resolved with python3, following symlinks):
#  - file_path, path, glob and pattern may contain only [A-Za-z0-9._/@+-] (globs also *), so no
#    ~ or $ expansion, glob lists, braces or negation reach the tool;
#  - no path (given or resolved) may be inside .git or ignored by git (git check-ignore
#    --no-index), except under node_modules; ignored files hold local secrets;
#  - file_path and path must resolve inside the repository root ($CLAUDE_PROJECT_DIR, else
#    git rev-parse --show-toplevel); the secret check runs on the given and the resolved path;
#  - Grep and Glob paths may not have hidden parts (such as .claude);
#  - a Grep glob or Glob pattern must be *.EXT, **/*.EXT or DIR/**/*.EXT with an EXT from
#    GLOB_EXTENSIONS, or an exact repository path without wildcards (checked like a path);
#  - a field this script doesn't know is refused.
# For anything broader, reviewers use git grep, which searches tracked files only.
#
# Bash: shell syntax is ruled out rather than parsed.
#  1. Only [A-Za-z0-9._/:=@,+%-] and single spaces, so bash splits the command into exactly
#     the words checked here (no quotes, $, #, ;, |, &, <, >, backticks, globs, newlines).
#  2. The words must start with one of the PREFIXES below.
#  3. Every word starting with - must be one of that prefix's options, spelled exactly (no
#     abbreviations, clustered flags or attached values). Options marked "=" take the next word.
#  4. No word may start with /, contain ../ or name a secret file. File arguments of cat, head,
#     tail, ls, wc and grep are also resolved (following symlinks) and confined like file-tool paths.
# Grep's type field must be one of GREP_TYPES.
# There is no recursive grep and no git fetch: reviewers search with the Grep tool, which skips
# git-ignored files, and the caller fetches before the review.

GIT_DIFF='--stat --name-only --name-status --oneline -p --no-color --no-ext-diff --no-textconv -- -n='
PREFIXES=(
  "git diff|$GIT_DIFF"
  "git log|$GIT_DIFF -S= -G="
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
GREP_TYPES='ts js json md yaml sql sh'
GLOB_EXTENSIONS='ts|tsx|js|jsx|mjs|cjs|json|md|mdx|yml|yaml|toml|prisma|sql|sh|css|html|txt'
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

resolve() { # $1 = path, relative to $cwd; prints the real path, following symlinks
  python3 -I -c 'import os, sys; print(os.path.realpath(os.path.join(sys.argv[2], sys.argv[1])))' "$1" "$cwd"
}

lexical() { # $1 = path, relative to $cwd; prints it made absolute without following symlinks,
             # cut after its first symlink below the root (git can't check a path beyond one)
  python3 -I -c '
import os, sys
p = os.path.normpath(os.path.join(sys.argv[2], sys.argv[1])); root = sys.argv[3]
if p.startswith(root + "/"):
    acc = root
    for part in p[len(root) + 1:].split("/"):
        acc = os.path.join(acc, part)
        if os.path.islink(acc):
            p = acc
            break
print(p)' "$1" "$cwd" "$root"
}

check_repo_path() { # $1 = absolute path inside the repository, $2 = label; refuses .git and ignored files
  local rel=${1#"$root"} status
  rel=${rel#/}
  [[ -z $rel ]] && return 0
  [[ /$rel/ == */.git/* ]] && block "$tool $2 is inside .git"
  # Ignored files hold local secrets (.env*, SENTRY_AUTH_TOKEN, .npmrc ...). node_modules is
  # ignored too but stays readable for type definitions; secret names in it are still refused.
  [[ $rel == node_modules/* || $rel == */node_modules/* ]] && return 0
  git -C "$root" check-ignore -q --no-index -- "$rel"; status=$?
  (( status == 0 )) && block "$tool $2 is a git-ignored file"
  (( status == 1 )) || block "git check-ignore failed for the $tool $2"
  return 0
}

check_path() { # $1 = given path, $2 = label; refuses secrets, ignored files and anything outside the repository
  local plain
  real=""  # left set for the caller
  [[ -n $1 ]] || block "$tool $2 is empty"
  is_secret "$1" && block "$tool on a secret file ($2)"
  real=$(resolve "$1") && [[ -n $real ]] || block "can't resolve the $tool $2"
  plain=$(lexical "$1") && [[ -n $plain ]] || block "can't resolve the $tool $2"
  [[ $real == "$root" || $real == "$root"/* ]] || block "$tool $2 is outside the repository"
  is_secret "${real#"$root"}" && block "$tool $2 resolves to a secret file"
  [[ $plain == "$root" || $plain == "$root"/* ]] && check_repo_path "$plain" "$2"
  check_repo_path "$real" "$2"
  return 0
}

command -v python3 >/dev/null 2>&1 || block "python3 is not installed, so paths can't be resolved"
cwd=$(printf '%s' "$input" | jq -r '.cwd // empty'); [[ -n $cwd ]] || cwd=$PWD
root=${CLAUDE_PROJECT_DIR:-$(git -C "$cwd" rev-parse --show-toplevel 2>/dev/null)}
[[ -n $root ]] || block "can't find the repository root"
root=$(cwd=/ resolve "$root") || block "can't resolve the repository root"

if [[ $tool == Read || $tool == Grep || $tool == Glob ]]; then
  printf '%s' "$input" | jq -e '.tool_input | type == "object"' >/dev/null 2>&1 || block "can't parse the $tool input"
  keys=$(printf '%s' "$input" | jq -r '.tool_input | keys[]')
  for key in $keys; do
    [[ $FILE_TOOL_FIELDS == *" $key "* ]] || block "$tool field $key is not one this guard knows"
  done
  for field in file_path path glob pattern type; do
    [[ $field == pattern && $tool != Glob ]] && continue
    printf '%s' "$input" | jq -e --arg f "$field" '.tool_input | has($f)' >/dev/null || continue
    value=$(printf '%s' "$input" | jq -er --arg f "$field" '.tool_input[$f] | strings') || block "$tool $field is not a string"
    # Plain characters only, checked on the raw JSON value: no ~, $, backticks, spaces, commas,
    # braces, ! or control characters. Globs may add *; one pattern per call.
    charset='\A[A-Za-z0-9._/@+-]+\z'; [[ $field == glob || $field == pattern ]] && charset='\A[A-Za-z0-9._/@+*-]+\z'
    printf '%s' "$input" | jq -e --arg f "$field" --arg re "$charset" '.tool_input[$f] | test($re)' >/dev/null \
      || block "$tool $field may contain only letters, digits and ._/@+- (and * in globs)"
    case $field in
      type) [[ " $GREP_TYPES " == *" $value "* ]] || block "Grep type must be one of: $GREP_TYPES" ;;
      file_path) check_path "$value" "$field" ;;
      path)
        check_path "$value" "$field"
        [[ ${real#"$root"}/ == */.*/* ]] && block "$tool path may not have hidden parts"
        ;;
      glob|pattern)
        if [[ $value =~ ^(([A-Za-z0-9_-][A-Za-z0-9_.-]*/)*\*\*/)?\*\.($GLOB_EXTENSIONS)$ ]]; then :
        elif [[ $value != *[\*\?\[\{]* ]]; then check_path "$value" "$field"
        else block "$tool $field must be *.EXT, **/*.EXT or DIR/**/*.EXT with a listed extension, or a plain path"
        fi
        ;;
    esac
  done
  exit 0
fi
[[ $tool == Bash ]] || block "tool $tool is not checked by this guard"

cmd=$(printf '%s' "$input" | jq -er '.tool_input.command // ""' 2>/dev/null) || block "can't parse the hook input"
[[ $cmd =~ ^[A-Za-z0-9._/:=@,+%~^-]+(\ [A-Za-z0-9._/:=@,+%~^-]+)*$ ]] \
  || block "only letters, digits, ._/:=@,+%- (and ~ or ^ in git revisions) and single spaces are allowed (no shell syntax)"
read -r -a words <<< "$cmd"

# A git revision with ~N or ^N suffixes, alone or as a range: HEAD~1, origin/main^, HEAD~3..HEAD.
REV='[A-Za-z0-9_/@-][A-Za-z0-9._/@-]*([~^][0-9]*)*'
for word in "${words[@]}"; do
  [[ $word == /* || $word == *../* || $word == .. ]] && block "path outside the repository: $word"
  is_secret "$word" && block "$word is a secret file"
  if [[ $word == *[~^]* ]]; then  # never a home directory; only git revision suffixes
    [[ ${words[0]} == git && $word =~ ^$REV(\.\.\.?$REV)?$ ]] || block "~ and ^ are allowed only as git revision suffixes: $word"
  fi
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
    elif [[ $prefix != git* && $prefix != gh* && $prefix != twg* ]]; then
      # A file argument of cat, head, tail, ls, wc or grep (grep's first one is its pattern):
      # resolve symlinks and confine it like the file tools. git reads committed blobs rather
      # than following working-tree symlinks, and git paths are already checked by name above.
      if [[ $prefix == grep && -z $grep_pattern_seen ]]; then grep_pattern_seen=1
      else check_path "$w" "argument"
      fi
    fi
    i=$((i + 1))
  done
  exit 0
done

block "${words[0]} ${words[1]:-} is not on the allowlist"
