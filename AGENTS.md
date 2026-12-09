# AGENTS.md — Queue Manager (`QM`) ADLC Entry Point

This repository follows an **Agentic Development Lifecycle (ADLC)** tailored for a **One Person Company (OPC)**. Every AI coding agent (Antigravity, Gemini CLI, Claude Code, Codex, Cursor) must follow these conventions.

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
| Parallel work (up to 4 independent issues) | `dispatching-parallel-agents`, one worktree and branch per issue |
| Before claiming done | `verification-before-completion` (the full gate in §3) |
| Review | `requesting-code-review` (an independent reviewer), `receiving-code-review` |
| Finish | `finishing-a-development-branch` |

These repository rules override the skills' defaults:
- **Specs** go into the existing docs: `docs/01-product/` for UX and flows, an ADR in `docs/02-architecture/` for design decisions, and the Jira issue for threat models and acceptance criteria. Not `docs/superpowers/`.
- **Plans** go in the PR description or the Jira issue. They aren't committed, so `writing-plans`' committed plan path doesn't apply. Its "commit often" advice is fine; the PR is squash-merged. Working files that `subagent-driven-development` and `executing-plans` write under `.superpowers/` stay uncommitted.
- **Worktrees** live in `.claude/worktrees/`, which is git-ignored, and are removed once their PR merges. This is the declared preference, so `using-git-worktrees` needn't ask.
- **Finishing a branch** always means push and open a PR. Never merge locally. The PR merges after CI is green and the independent review approves.
- **Design approval:** `brainstorming` waits for a human to approve the design. Here the design is approved by being written into the docs, ADR or Jira issue and passing the independent review. The owner decides only product questions and the gates in `docs/00-overview/ADLC-Workflow.md` §2. Questions go first to the docs and the Jira issue.
- **Reviews inside a plan:** the per-task reviews of `subagent-driven-development` don't replace the independent PR review in §3.

---

## 3. ADLC Execution Rules (Non-Negotiable)

1. **Ticket-Driven Branches**: One Jira issue per branch, named `<type>/QM-<id>-<short-slug>` (e.g., `chore/QM-7-monorepo-ci`). At most 4 issues are in progress at once, each in its own git worktree. Never commit feature work directly to `main`.
2. **Jira Lifecycle**: Move the issue to **In Progress** (`twg jira workitem transition --id QM-<id> --transition-id 21`) before creating its branch or starting any work on it, including bugs filed mid-sprint and work handed to an agent. Move it to **Done** (transition `31`) only after the change is merged and verified, with an evidence comment (commands and results; screenshots attached with `twg jira workitem attachment upload`).
3. **A Bug for Every Defect**: Every defect found (in review, QA, on a device or in production) gets its own Jira Bug under the bugs epic `QM-59`, in the active sprint, before its fix starts. Don't fold a defect into an unrelated or finished story. Bug fixes start with a test that fails because of the bug, committed before the fix.
4. **Conventional Commits**: `<type>(QM-<id>): <imperative summary>` (links commits/PRs to Jira).
5. **Verification Gate**: Before claiming any task is done, run the full gate after the final edit and observe every step passing. In a fresh clone or worktree, set up first, as CI does: `npm install && npm run build --workspace=@qm/shared && npm run db:generate --workspace=@qm/api`. Then: `npm audit --audit-level=critical && npm run lint && npm run typecheck && npm test && npm run build && EXPO_PUBLIC_API_URL=https://queue-manager-api-q4co.onrender.com/api/v1 npm run build:web --workspace=@qm/mobile`. The API's database suites (`*.db.test.ts`) skip unless `TEST_DATABASE_URL` points at a migrated database whose name contains `test`. CI always runs them, so run them locally when a change touches the database. Always set `DATABASE_URL` explicitly for Prisma commands that touch a database.
6. **Independent Review Gate**: Non-trivial code changes must be reviewed by `sdlc-code-reviewer` (or an independent review subagent that didn't write the change) before merge.
7. **Docs & Tracker Sync**: Update `docs/` and Jira/Confluence (through `twg` or the Atlassian MCP) whenever contracts, schemas, or ticket statuses change. Fetch a Jira issue or Confluence page immediately before editing it.
8. **Stop on a Refusal**: If a permission check, branch protection or hook refuses an action (e.g., a force-push), stop and report it. Don't route around it.

See `docs/00-overview/ADLC-Workflow.md` for the full agent pipeline and human-in-the-loop gates.
