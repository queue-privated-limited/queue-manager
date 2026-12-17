# AGENTS.md — Queue Manager (`QM`) ADLC Entry Point

This repository follows an **Agentic Development Lifecycle (ADLC)** tailored for a **One Person Company (OPC)**. Every AI coding agent (Claude Code, Codex, Gemini CLI, Antigravity, Cursor, GitHub Copilot, Windsurf) must follow these conventions. §5 lists how each tool finds this file, the skills and the agent definitions.

---

## 1. Project Context & Architecture

- **Product**: Queue Manager (`QM`) — multi-role digital queue & appointment platform (`USER`, `OPERATOR`, `SERVICE_PROVIDER`).
- **Tech Stack (ADR-001)**: TypeScript monorepo (`apps/mobile` Expo React Native, `apps/api` Next.js App Router `/api/v1/*`, `packages/shared` Zod/DTOs) + PostgreSQL + Prisma ORM.
- **Docs-as-Code**: All product, UX, architecture, and SDLC specs live in `docs/` and sync to Confluence (`QM` space on `babe8901-jira.atlassian.net`).
- **UX Diagrams**: `docs/01-product/diagrams/UX-flow.drawio`.

---

## 2. SDLC Persona Skills (`.agents/skills/`)

Activate the matching persona skill for the phase of work—never mix responsibilities blindly:

| Phase | Skill | Primary Output |
| :--- | :--- | :--- |
| **Product / Scoping** | `sdlc-product-manager` | PRD updates, Jira Stories (DoR), Sprint Goals, KPIs |
| **UX / Flows** | `sdlc-ux-designer` | Mermaid flows, ASCII wireframes, 4 UI states, a11y specs |
| **Architecture / Data** | `sdlc-architect` | ADRs (`docs/02-architecture/`), Prisma schema, `/api/v1/*` contracts, RBAC |
| **Security & Privacy** | `sdlc-security-privacy` | Threat model before implementation (auth, sessions, invites, personal data, rate limits), DPDP privacy, secrets & alert triage |
| **Implementation** | `sdlc-fullstack-engineer` | Vertical-slice code (`apps/*`, `packages/*`) + story unit/integration tests |
| **Code & Security Review** | `sdlc-code-reviewer` | Unbiased PR/diff review (`Approve` / `Request Changes`) |
| **QA & Verification** | `sdlc-qa-engineer` | Integration/E2E suites, seed fixtures, edge-case/RBAC probing, sign-off |
| **CI / Release / Operations** | `sdlc-devops-release` | GitHub Actions, `prisma migrate deploy`, SemVer tags, rollbacks, monitoring, incidents, backups & restore drills |

### Superpowers process skills

Where the `superpowers` plugin is installed (Claude Code, Antigravity), use its process skills inside the persona work. Agents without it follow the same steps by hand.

| ADLC step | Superpowers skill |
| :--- | :--- |
| Design & spec | `brainstorming` (new behaviour), `writing-plans` (multi-step work) |
| Implementation | `using-git-worktrees`, `test-driven-development`, `executing-plans` or `subagent-driven-development` (tasks of one plan, one after another); `systematic-debugging` for any bug, failing test or red CI |
| Parallel work (up to 4 issues in active implementation) | `dispatching-parallel-agents`, one worktree and branch per issue |
| Before claiming done | `verification-before-completion` (the full gate in §3) |
| Review | `requesting-code-review` (an independent reviewer), `receiving-code-review` |
| Finish | `finishing-a-development-branch` |

These repository rules override the skills' defaults:
- **Specs** go into the existing docs: `docs/01-product/` for UX and flows, an ADR in `docs/02-architecture/` for design decisions, and the Jira issue for threat models and acceptance criteria. Not `docs/superpowers/`.
- **Plans** go in the PR description or the Jira issue. They aren't committed, so `writing-plans`' committed plan path doesn't apply. Its "commit often" advice is fine; the PR is squash-merged. Working files that `subagent-driven-development` and `executing-plans` write under `.superpowers/` stay uncommitted.
- **Worktrees** live in `.claude/worktrees/`, which is git-ignored, and are removed once their PR merges. This is the declared preference, so `using-git-worktrees` needn't ask.
- **Finishing a branch** always means push it and get a PR merged, one open PR at a time (§3.10). Never merge locally. The PR merges after CI is green and the independent review approves.
- **Design approval:** `brainstorming` waits for a human to approve the design. Here the design is approved by being written into the docs, ADR or Jira issue and passing the independent review. The owner decides only product questions and the gates in `docs/00-overview/ADLC-Workflow.md` §2. Questions go first to the docs and the Jira issue.
- **Reviews inside a plan:** the per-task reviews of `subagent-driven-development` don't replace the independent PR review in §3.

---

## 3. ADLC Execution Rules (Non-Negotiable)

1. **Ticket-Driven Branches**: One Jira issue per branch, named `<type>/QM-<id>-<short-slug>` (e.g., `chore/QM-7-monorepo-ci`). Keep 4 issues in active implementation (**In Progress**), never more, until the sprint has no startable work, each in its own git worktree, taking them only from the active sprint, never the backlog. Issues that are only waiting don't count (§3.2). An issue that can't merge yet (for example, one that must ship in a later release) is still built and reviewed now; its branch stays pushed without a PR, and the issue moves to **On Hold** (§3.2), until it can merge (§3.10). Never commit feature work directly to `main`.
2. **Jira Lifecycle**: Move the issue to **In Progress** (`twg jira workitem transition --id QM-<id> --transition-id 21`) before creating its branch or starting any work on it, including bugs filed mid-sprint and work handed to an agent. Move an issue that is only waiting (on a scheduled job, an external event or the owner) to **On Hold** (transition `2`), with a comment saying what it waits for; move it back to **In Progress** (`21`) when work resumes, or to Done once the wait ends in verification. Move it to **Done** (transition `31`; for a Bug, fill its Root cause analysis first, §3.3) only after the change is merged and verified, with an evidence comment (commands and results; screenshots attached with `twg jira workitem attachment upload`).
3. **A Bug for Every Defect**: Every defect found (in review, QA, on a device or in production) gets its own Jira Bug under the bugs epic `QM-59`, in the active sprint, before its fix starts. Don't fold a defect into an unrelated or finished story. Bug fixes start with a test that fails because of the bug, committed before the fix. Before a Bug moves to **Done**, fill its **Root cause analysis** field (`customfield_10044`: what caused it, why it wasn't caught earlier, and the change that stops it recurring), as a rich-text (ADF) document: `twg jira workitem update --id QM-<id> --fields-json '{"customfield_10044":{"type":"doc","version":1,"content":[{"type":"paragraph","content":[{"type":"text","text":"..."}]}]}}'` (a plain string is refused). Jira refuses Done on a Bug while it's empty (QM-182); Bugs keep the same transition ids.
4. **Conventional Commits**: `<type>(QM-<id>): <imperative summary>` (links commits/PRs to Jira).
5. **Verification Gate**: Before claiming any task is done, run the full gate after the final edit and observe every step passing. In a fresh clone or worktree, set up first, as CI does: `npm install && npm run build --workspace=@qm/shared && npm run db:generate --workspace=@qm/api`. Then: `npm audit --audit-level=critical && npm run lint && npm run typecheck && npm test && npm run build && EXPO_PUBLIC_API_URL=https://queue-manager-api-q4co.onrender.com/api/v1 npm run build:web --workspace=@qm/mobile`. The API's database suites (`*.db.test.ts`) skip unless `TEST_DATABASE_URL` points at a migrated database whose name contains `test`. CI always runs them, so run them locally when a change touches the database. Always set `DATABASE_URL` explicitly for Prisma commands that touch a database.
6. **Independent Review Gate**: Non-trivial code changes must be reviewed by `sdlc-code-reviewer` (or an independent review subagent that didn't write the change) before merge.
7. **Docs & Tracker Sync**: Update `docs/` and Jira/Confluence (through `twg` or the Atlassian MCP) whenever contracts, schemas, or ticket statuses change. Fetch a Jira issue or Confluence page immediately before editing it.
8. **Stop on a Refusal**: If a permission check, branch protection or hook refuses an action (e.g., a force-push), stop and report it. Don't route around it.
9. **Changelog Fragments**: A PR never edits `CHANGELOG.md`. It adds its entry as `changes/QM-<id>.md`: a section line (`Added`, `Changed`, `Removed`, `Fixed` or `Security`), a blank line, then the entry (`changes/README.md`). Only the release PR, titled `chore(QM-<id>): prepare release vX.Y.Z ...`, changes `CHANGELOG.md`, by running `node scripts/collect-changes.mjs vX.Y.Z <YYYY-MM-DD>`; the PR Hygiene `changelog` job fails any other PR that changes it.
10. **One Open PR at a Time**: Build in parallel, but raise PRs one at a time. A builder pushes its branch after the gate and its review, without opening a PR. The caller merges `origin/main` into the next branch, opens its PR (so checks run once), and merges it as soon as CI is green. A PR opens only when it can merge now, so a branch held for a later release (§3.1) gets no PR until then. Fix review findings before the PR opens, not as follow-up pushes. The open PR never falls behind `main`, so its checks run once. Dependabot PRs are outside this limit; if merging one puts the open PR behind, run `gh pr update-branch` on it.

---

## 4. Agent Definitions (Separate-Context Roles)

Four roles run in a context of their own, as subagents or custom agents. Their definitions (§5) are thin: each names its skill and points here. The skill and this file stay the single source of truth.

| Agent | Skill | Tools |
| :--- | :--- | :--- |
| `qm-builder` | `sdlc-fullstack-engineer` | All, in its own git worktree |
| `qm-code-reviewer` | `sdlc-code-reviewer` | Read-only (§5 says how each tool enforces it) |
| `qm-security-reviewer` | `sdlc-security-privacy` | Read-only (§5 says how each tool enforces it) |
| `qm-verifier` | `sdlc-qa-engineer` | All |

**Every agent**, on top of §3:
- If it changes files, runs the full gate (§3.5) after its final edit and quotes the commands and their final output in its report. Stops and reports when an action is refused (§3.8).
- Adds no AI attribution to commits, PR descriptions or Jira: no `Co-Authored-By` trailer naming an AI, no session links, no "Generated with" footers.
- Sets `DATABASE_URL` explicitly on every Prisma command that touches a database, and locally uses only databases whose name ends in `_test` (stricter than the `test` check in §3.5, on purpose). Never touches the dev or production database.
- Never prints secrets (tokens, keys, passwords, connection strings); it names the variable instead.
- Reports back to whoever started it. Merging, tagging and moving an issue to Done stay with the caller.

**`qm-builder`**: moves the issue to In Progress (§3.2) before branching; works in its own worktree under `.claude/worktrees/` on `<type>/QM-<id>-<slug>` from `origin/main`; for a bug, commits the failing test before the fix; records the change in `changes/QM-<id>.md`, never `CHANGELOG.md` (§3.9); pushes its branch after the gate and its review, and reports the PR title and body; the caller opens the PR when it is next (§3.10). Never merges.

**`qm-code-reviewer`, `qm-security-reviewer`**: never edit files, commit, push, or comment, review or change status on GitHub or Jira. They return the verdict and findings in the skill's output format to the caller. Where a tool gives them a shell, only read-only commands (`git diff`/`log`/`show`, `gh pr view`/`diff`/`checks`); they read CI results instead of running the gate. They read a change from git, never from a builder's worktree: `gh pr diff <n>` or `git diff origin/main...<branch>` for the diff, and `git show <branch-or-sha>:<path>` for a whole changed or added file, and `git show`/`git grep` at the reviewed commit for any other file, since the main checkout may be on another commit. `.claude/worktrees/` is git-ignored, so the Claude Code guard refuses it, and a worktree can hold edits the PR doesn't. Reviewers without a shell read the PR's branch checked out in their own workspace, or the output of those commands that the caller passes them. The security reviewer checks a design or a diff against the skill's abuse cases and privacy rules. The caller records what the reviewers can't write: the threat model in the Jira issue, a Bug for each defect (§3.3) and follow-up issues.

**`qm-verifier`**: doesn't change product code. Verifies as the skill says, files each defect as its own Bug (§3.3) and attaches evidence to the issue.

---

## 5. Tool Support

Checked against each tool's documentation on 2026-12-10 (sources in the QM-122 PR). The skills live once in `.agents/skills/`; `.claude/skills/<name>` are symlinks to them.

| Tool | Reads this file | Persona skills from | Agent definitions (§4) |
| :--- | :--- | :--- | :--- |
| Claude Code | natively from v2.1.277, as long as the repo has no `CLAUDE.md`, `.claude/CLAUDE.md` or `CLAUDE.local.md` (any of them stops that read) | `.claude/skills/` (symlinks) | `.claude/agents/qm-*.md`. The reviewers get no edit tools; they use Read, Grep and Glob for files (recursive search only through the Grep tool, which skips git-ignored files) and Bash only for git, gh and twg reads, so they read a builder's change through git (§4); the caller fetches before the review. A `PreToolUse` hook on Bash, Read, Grep and Glob (`.claude/hooks/reviewer-guard.sh`, needs `jq`) refuses secret files (`.env*` except `.env.example`, `settings.local.json`, case-insensitively), anything inside `.git`, and any file git ignores (such as `SENTRY_AUTH_TOKEN` or `.npmrc`; `node_modules` excepted), in every tool. Read, Grep and Glob paths and globs may hold only plain characters (no `~`, `$`, spaces, commas, braces or `!`) and must resolve, following symlinks, inside the repository; Grep and Glob globs must be `*.EXT`, `**/*.EXT` or `DIR/**/*.EXT` for listed source extensions, or a plain path. Broader searches use `git grep`, which sees tracked files only. For Bash it accepts only commands made of plain words (no quotes, `$`, pipes, redirection or other shell syntax), so bash sees exactly the words the hook checked, and then only listed read commands with exactly spelled options; file arguments of cat, head, tail, ls, wc and grep are resolved and confined like the file tools' paths (git reads committed blobs, so its paths are checked by name). It is an allowlist guard rail, not a sandbox: the parent session's permission mode still applies, and git's repository and user config are trusted. `gh run view --log-failed` stays allowed, but a CI log can show values a job derived from secrets, since GitHub masks only registered secrets. Reviewers read CI results rather than running the gate |
| OpenAI Codex | natively | `.agents/skills/` | `.codex/agents/qm-*.toml`, named `qm_builder` etc. Subagents inherit the parent's sandbox, so the reviewers are read-only only by instruction unless the parent session is read-only (`/permissions`) |
| Gemini CLI (paid API keys only: it stopped serving Google AI Pro/Ultra and free users on 2026-06-18, replaced by Antigravity CLI) | via `GEMINI.md` (`@AGENTS.md`) | `.agents/skills/` | `.gemini/agents/qm-*.md`; the reviewers have only read and search tools and no shell |
| Antigravity (IDE and CLI) | natively | `.agents/skills/` | none: `.agents/agents/` documents only `read_file`, `edit_file`, `write_file` and `run_command`, no search or list tool, so a reviewer would need the shell, and a wrong tool name hangs the subagent |
| Cursor | natively | `.agents/skills/` | reads `.claude/agents/` (`readonly: true` on the reviewers) |
| GitHub Copilot (VS Code, coding agent) | natively | `.agents/skills/` | `.github/agents/qm-*.agent.md`; the reviewers have only `read` and `search`. The coding agent has no `twg` and opens its own PR branch, so its `qm-builder` needs the issue already In Progress. VS Code also lists `.claude/agents/` |
| Windsurf (Devin Desktop) | natively | `.agents/skills/` | none: custom subagents aren't documented yet |

**Windows checkouts:** `.claude/skills/` holds git symlinks. With `core.symlinks=false` (the Git for Windows default without Developer Mode) they check out as one-line text files and Claude Code finds no skills. Enable Developer Mode, then `git config core.symlinks true` and `git checkout -- .claude/skills`. Otherwise copy `.agents/skills/*` into `.claude/skills/` locally and don't commit the copies. The other tools read `.agents/skills/` directly and aren't affected.

See `docs/00-overview/ADLC-Workflow.md` for the full agent pipeline and human-in-the-loop gates.

---

## Agent skills

Where the engineering skills (`to-tickets`, `triage`, `to-spec`, `improve-codebase-architecture`, `domain-modeling`) read and write: the issue tracker, triage labels and domain docs.

### Issue tracker

Jira project QM (`babe8901-jira.atlassian.net`), through the `twg` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

The five default triage labels (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`), used as Jira labels on QM issues. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` at the repo root (created lazily); ADRs in `docs/02-architecture/`. See `docs/agents/domain.md`.

