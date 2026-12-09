#!/usr/bin/env bash
# PreToolUse hook for the read-only reviewer agents (qm-code-reviewer, qm-security-reviewer).
# Claude Code sends the Bash call as JSON on stdin; exit 2 blocks it and shows stderr to the agent.
#
# An ALLOWLIST guard rail, not a sandbox. Every segment of the command (split on |, &&, ||, ;
# and newlines) must start with an allowed read-only command and pass its argument rules;
# anything else is refused. Command and process substitution, subshells, grouping, background
# jobs, heredocs, input redirection and output redirection (other than >/dev/null, 2>/dev/null,
# 2>&1 and 1>&2) are refused outright. The parent session's permission mode still applies.
# It fails closed: a missing jq or python3, or unreadable input, blocks the call.
#
# Allowed commands (the rules for each are in the Python below):
#   read tools: cat head tail grep rg ls wc sort uniq cut tr diff comm jq awk basename dirname
#               realpath pwd echo printf true test [ date file stat du find
#   git:  diff log show status blame ls-files ls-tree rev-parse merge-base grep cat-file shortlog
#         describe fetch, and branch with no arguments or --list/-a/-r/--show-current
#   gh:   pr view|diff|checks|list|status, run view|list, issue view|list, repo view,
#         api with GET only and no request body
#   twg:  get, query, list, search, changelog (no write verb anywhere)
# Reviewers read CI results; they don't run the gate, npm, scripts or interpreters.

block() { echo "Blocked by reviewer-readonly-bash: $1. Reviewers may run only the read-only allowlist in .claude/hooks/reviewer-readonly-bash.sh (AGENTS.md §4)." >&2; exit 2; }

command -v jq >/dev/null 2>&1 || block "jq is not installed, so the command can't be checked"
command -v python3 >/dev/null 2>&1 || block "python3 is not installed, so the command can't be checked"
input=$(cat) || block "can't read the hook input"
cmd=$(printf '%s' "$input" | jq -er '.tool_input.command // ""' 2>/dev/null) || block "can't parse the hook input"

reason=$(printf '%s' "$cmd" | python3 -I -c '
import re, shlex, sys

READ_TOOLS = {"cat", "head", "tail", "grep", "rg", "ls", "wc", "sort", "uniq", "cut", "tr", "diff",
              "comm", "jq", "awk", "basename", "dirname", "realpath", "pwd", "echo", "printf",
              "true", "test", "[", "date", "file", "stat", "du", "find"}
GIT_READ = {"diff", "log", "show", "status", "blame", "ls-files", "ls-tree", "rev-parse",
            "merge-base", "grep", "cat-file", "shortlog", "describe", "fetch", "branch"}
GIT_BRANCH_ARGS = {"--list", "-a", "--all", "-r", "--remotes", "--show-current", "-v", "-vv"}
GH_READ = {("pr", "view"), ("pr", "diff"), ("pr", "checks"), ("pr", "list"), ("pr", "status"),
           ("run", "view"), ("run", "list"), ("issue", "view"), ("issue", "list"), ("repo", "view")}
TWG_READ = {"get", "query", "list", "search", "changelog"}
TWG_WRITE = {"create", "update", "transition", "delete", "upload", "link", "add", "edit",
             "assign", "move", "remove", "set", "comment"}
SAFE_ENV = {"GIT_PAGER=cat", "PAGER=cat", "NO_COLOR=1"}
# Exact tokens only, each followed by whitespace, a separator or the end of input.
ALLOWED_REDIRECT = re.compile(r"(?:2>&1|1>&2|>&2|&> ?/dev/null|[12]?> ?/dev/null)(?=\s|$|[;|&])")

class Refused(Exception):
    pass

def scan(cmd):
    """Check the raw command outside quotes; return it with allowed redirections removed
    and unquoted newlines turned into ;."""
    out, i, q = [], 0, None
    while i < len(cmd):
        c = cmd[i]
        if q == "\x27":
            if c == "\x27": q = None
            out.append(c); i += 1; continue
        if c == "\\" and i + 1 < len(cmd):
            out.append(cmd[i:i + 2]); i += 2; continue
        if q == "\"":
            if c == "\"": q = None
            elif c == "`" or cmd.startswith("$(", i): raise Refused("command substitution")
            out.append(c); i += 1; continue
        if c in "\x27\"":
            q = c; out.append(c); i += 1; continue
        if c == "`" or cmd.startswith("$(", i): raise Refused("command substitution")
        at_word_start = i == 0 or cmd[i - 1] in " \t\n;|&"
        m = ALLOWED_REDIRECT.match(cmd, i) if at_word_start else None
        if m:
            out.append(" "); i = m.end(); continue
        if c in "<>": raise Refused("redirection, heredoc or process substitution")
        if c in "(){}": raise Refused("subshell, grouping or brace expansion")
        if c == "&" and not cmd.startswith("&&", i) and not (i > 0 and cmd[i - 1] == "&"):
            raise Refused("background job")
        out.append(";" if c == "\n" else c); i += 1
    if q: raise Refused("unbalanced quotes")
    return "".join(out)

def segments(cmd):
    lex = shlex.shlex(cmd, posix=True, punctuation_chars="|&;")
    lex.whitespace_split = True
    lex.commenters = ""
    seg = []
    for tok in lex:
        if tok in ("|", "||", "&&", ";"):
            if seg: yield seg
            seg = []
        elif tok and set(tok) <= set("|&;"):
            raise Refused("operator " + tok)
        else:
            seg.append(tok)
    if seg: yield seg

def check_git(args):
    i = 0
    while i < len(args) and args[i].startswith("-"):
        a = args[i]
        if a in ("--no-pager", "-P"): i += 1
        elif a == "-C" and i + 1 < len(args): i += 2
        elif a == "-c" and i + 1 < len(args) and args[i + 1].startswith("color."): i += 2
        else: raise Refused("git option " + a)
    if i >= len(args) or args[i] not in GIT_READ:
        raise Refused("git " + (args[i] if i < len(args) else "with no subcommand") + " is not a read subcommand")
    sub, rest = args[i], args[i + 1:]
    if sub == "branch" and any(a not in GIT_BRANCH_ARGS for a in rest):
        raise Refused("git branch accepts only --list, -a, -r, -v or --show-current")
    if any(a.startswith(("--output", "--upload-pack", "--open-files-in-pager", "--ext-diff")) or a == "-O" for a in rest):
        raise Refused("git option that writes a file or runs a program")
    if sub == "fetch" and any(":" in a or a.startswith(("--refmap", "--recurse")) for a in rest):
        raise Refused("git fetch into local refs")

def check_gh(args):
    words = [a for a in args if not a.startswith("-")]
    if words[:1] == ["api"]:
        for j, a in enumerate(args):
            method = None
            if a in ("-X", "--method") and j + 1 < len(args): method = args[j + 1]
            elif a.startswith("--method="): method = a.split("=", 1)[1]
            elif a.startswith("-X") and len(a) > 2: method = a[2:]
            if method is not None and method.upper() != "GET":
                raise Refused("gh api with method " + method)
            if a in ("-f", "-F", "--field", "--raw-field", "--input") or re.match(r"^(-[fF].|--(raw-)?field=|--input=)", a):
                raise Refused("gh api with a request body")
        return
    if tuple(words[:2]) not in GH_READ:
        raise Refused("gh " + " ".join(words[:2]) + " is not a read command")

def check_twg(args):
    if any(a in TWG_WRITE for a in args): raise Refused("twg write verb")
    if not any(a in TWG_READ for a in args): raise Refused("twg without a read verb")

def check_segment(seg):
    while seg and re.match(r"^[A-Za-z_][A-Za-z0-9_]*=", seg[0]):
        if seg[0] not in SAFE_ENV: raise Refused("environment assignment " + seg[0])
        seg = seg[1:]
    if not seg: return
    name, args = seg[0], seg[1:]
    if name == "git": return check_git(args)
    if name == "gh": return check_gh(args)
    if name == "twg": return check_twg(args)
    if name not in READ_TOOLS: raise Refused(name + " is not on the allowlist")
    if name == "find" and any(a in ("-delete", "-exec", "-execdir", "-ok", "-okdir", "-fls") or a.startswith("-fprint") for a in args):
        raise Refused("find action that runs a program or writes a file")
    if name == "awk" and any("system" in a or ">" in a or "|" in a or a.startswith(("-i", "--include", "-f", "--file")) or "inplace" in a for a in args):
        raise Refused("awk program that writes, pipes or runs a program")
    if name == "sort" and any(a.startswith(("-o", "--output", "--compress-program")) for a in args):
        raise Refused("sort writing a file or running a program")
    if name == "rg" and any(a.startswith(("--pre", "--search-zip", "-z")) for a in args):
        raise Refused("rg option that runs a program")
    if name == "uniq" and len([a for a in args if not a.startswith("-")]) > 1:
        raise Refused("uniq with an output file")
    if name == "date" and any(a.startswith(("-s", "--set")) for a in args):
        raise Refused("date setting the clock")
    if name == "file" and "-C" in args:
        raise Refused("file -C writes a file")

try:
    cmd = sys.stdin.read()
    for seg in segments(scan(cmd)):
        check_segment(seg)
except Refused as e:
    print(e); sys.exit(1)
except Exception as e:
    print("can not parse the command (" + type(e).__name__ + ")"); sys.exit(1)
')
status=$?
[ $status -eq 0 ] || block "${reason:-the command check failed}"
exit 0
