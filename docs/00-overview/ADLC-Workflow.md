# ADLC Workflow — Agentic Development Lifecycle (`QM`)

> **Confluence Equivalent**: Space `QM` → `ADLC Workflow`

The **Agentic Development Lifecycle (ADLC)** operationalizes our OPC SDLC so a solo founder can orchestrate specialized AI agents across every stage—from Jira ticket pickup to production release—with deterministic quality gates.

---

## 1. End-to-End Agent Pipeline

```text
[1. Jira Ticket (QM-XX)]
   │  (sdlc-product-manager: DoR check, Acceptance Criteria, active sprint, fix version)
   │  Transition QM-XX -> In Progress BEFORE any branch, code or agent starts
   ▼
[2. Design & Spec Gate]  ──(if UI/UX)──▶ [ sdlc-ux-designer ] (Mermaid + 4 UI states + a11y)
   │                     ──(if API/DB)─▶ [ sdlc-architect ]   (Schema + /api/v1/* + RBAC)
   │                     ──(if auth/PII)▶ [ sdlc-security-privacy ] (threat model + privacy, in the issue)
   │                         superpowers: brainstorming, writing-plans
   ▼
[3. Implementation]      ──▶ [ sdlc-fullstack-engineer ]
   │                         Branch: <type>/QM-<id>-<slug>, own git worktree (max 4 in active implementation)
   │                         Bugs: failing test first; vertical slice + story tests
   │                         Full gate (audit, lint, typecheck, test, build, web build)
   │                         Changelog entry in changes/QM-<id>.md, never CHANGELOG.md (QM-177)
   │                         superpowers: using-git-worktrees, test-driven-development,
   │                         systematic-debugging, verification-before-completion
   ▼
[4. Independent Review]  ──▶ [ sdlc-code-reviewer ] (fresh-eyes diff + security/RBAC audit)
   │                         Verdict: Approve | Request Changes (before any PR opens)
   │                         One open PR at a time: caller merges main in, opens PR, CI green, squash-merge
   │                         superpowers: requesting-/receiving-code-review, finishing-a-development-branch (PR only)
   ▼
[5. QA on dev]           ──▶ [ sdlc-qa-engineer ]     (merge deploys to dev: web via Playwright,
   │                                                   Android on an emulator or phone via
   │                                                   mobile-mcp,
   │                                                   Maestro and adb; evidence)
   │                         The web e2e suite (QM-142, e2e-dev.yml) runs after each dev deploy
   │                         and each web/e2e-only merge (QM-154) and marks the commit
   │                         "E2E (dev)"; red = a regression to fix
   │                         first. Checks by hand cover what it doesn't (e2e/README.md)
   │                         Defects found -> new Bug under QM-59 (In Progress before its fix)
   │                         Waiting only (job, event, owner) -> On Hold, outside the limit of 4
   ▼
[6. Sync & Close]        ──▶ Evidence comment + screenshots on QM-XX, then -> Done; docs/ synced
   ▼
[7. Release]             ──▶ [ sdlc-devops-release ] (owner says "tag": vX.Y.Z tag -> Migrate & Deploy
                              with production approval, Jira version released, /health commit checked)
                              The release PR runs scripts/collect-changes.mjs to build CHANGELOG.md
```

---

## 2. Human-in-the-Loop (HITL) Checkpoints

The solo founder acts as **Product Owner & Release Approver** at 3 lightweight gates:
1. **Sprint Commitment**: Approve Sprint scope in Jira (`To Do` → Active Sprint).
2. **Architecture / Schema Changes**: Approve new ADRs (`docs/02-architecture/ADR-XXX-*.md`) or breaking migrations.
3. **Production Release**: Say "tag" to cut `vX.Y.Z`, and approve the `production` environment deployment, after `sdlc-qa-engineer` sign-off. Agents never tag or approve production deployments on their own.

---

## 3. Tooling Layer for Agents

| Capability | Primary Tool | Fallback / Notes |
| :--- | :--- | :--- |
| **Jira Issues, Sprints, Boards** | `twg jira` / Atlassian Remote MCP | Keep titles clean (no `[S1.x]` prefixes); use native Epics & Sprints; comments use explicit `<a href>` links |
| **Confluence Docs** | `twg confluence` / Atlassian Remote MCP (`live_doc`) | `docs/` in Git is source of truth; sync milestones to `QM` space |
| **Git & PRs** | `git` + `gh` CLI | PR template enforces DoD & `QM-XX` traceability |
| **Web e2e on dev** | `e2e/` Playwright suite, `.github/workflows/e2e-dev.yml` (`QM-142`) | Runs after each dev deploy, after each merge that changes only the web app or the suite (QM-154, once dev's web serves it), and on `gh workflow run e2e-dev.yml --ref main`; locally `npm run e2e` (see `e2e/README.md`). Not part of the gate, which stays offline |
| **Skill Discovery** | `.agents/skills/sdlc-*/SKILL.md` | Routed via `AGENTS.md` / `GEMINI.md`; Claude Code via the `.claude/skills/` symlinks (`AGENTS.md` §5) |
| **Separate-context agents** | `qm-builder`, `qm-code-reviewer`, `qm-security-reviewer`, `qm-verifier` | Defined per tool (`.claude/agents/`, `.codex/agents/`, `.gemini/agents/`, `.github/agents/`); roles and rules in `AGENTS.md` §4 |

---

## 4. Agent Environment Setup (Pre-Work Checklist)

Before an AI agent starts work on `Queue-Manager`, ensure the local environment has:

1. **Repo SDLC Skills** *(auto-discovered)*: `.agents/skills/sdlc-*` (8 persona skills). Process skills from the `superpowers` plugin are mapped to ADLC steps in `AGENTS.md` §2.
   - Check that your tool sees the persona skills and the four agents (`AGENTS.md` §4–§5). Claude Code: from the checkout, `claude -p "List every subagent type whose name starts with qm- and every skill whose name starts with sdlc-" --max-turns 1` names the four `qm-*` agents and the eight `sdlc-*` skills.
   - Windows: `.claude/skills/` holds symlinks. Enable Developer Mode and `git config core.symlinks true` before checking out, or follow the fallback in `AGENTS.md` §5.
   - Use `qm-builder` for implementation, `qm-code-reviewer` (and `qm-security-reviewer` for auth or personal data) for the independent review, and `qm-verifier` for QA on dev.
2. **Global Stack Skills**:
   ```bash
   npx -y skills@latest add expo/skills --skill '*' -g -y
   npx -y skills@latest add prisma/skills --skill '*' -g -y
   ```
3. **Antigravity (`agy`) Plugins**: `typescript-lsp`, `render`, `code-review`, `security-guidance`, `superpowers`, `commit-commands`, `context7`.
4. **Atlassian & GitHub Connectivity**:
   - `gh auth status` authenticated for `queue-privated-limited/queue-manager`.
   - `twg` CLI (`twg login`, `twg upkeep enable`, `twg skills install`) and/or the `atlassian` MCP (`npx -y mcp-remote https://mcp.atlassian.com/v2/mcp`), signed in to `babe8901-jira.atlassian.net`, for Jira and Confluence.
   - `adb` with an Android emulator running or a test phone connected, for device checks (emulator setup: `e2e/README.md`, "Android suite"); `npx eas-cli@28.2.0` logged in for builds and updates.
   - Phone tools (`QM-147`; which one fits which job: `sdlc-qa-engineer`). Maestro needs Java 17+: `brew install mobile-dev-inc/tap/maestro`. Then add both MCP servers to Claude Code at local scope (not committed), telemetry off:
     ```bash
     claude mcp add mobile-mcp -s local -e MOBILEMCP_DISABLE_TELEMETRY=1 -- npx -y @mobilenext/mobile-mcp@latest
     claude mcp add maestro -s local -e MAESTRO_CLI_NO_ANALYTICS=1 -- maestro mcp
     ```
     Also export `MAESTRO_CLI_NO_ANALYTICS=1` in the shell profile for `maestro` CLI runs. Tools without these MCP servers use the `maestro` CLI and `adb` from the shell.
