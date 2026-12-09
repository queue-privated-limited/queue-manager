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
| **Implementation** | `sdlc-fullstack-engineer` | Vertical-slice code (`apps/*`, `packages/*`) + story unit/integration tests |
| **Code & Security Review** | `sdlc-code-reviewer` | Unbiased PR/diff review (`Approve` / `Request Changes`) |
| **QA & Verification** | `sdlc-qa-engineer` | Integration/E2E suites, seed fixtures, edge-case/RBAC probing, sign-off |
| **CI / Release** | `sdlc-devops-release` | GitHub Actions, `prisma migrate deploy`, SemVer tags, rollbacks |

---

## 3. ADLC Execution Rules (Non-Negotiable)

1. **Ticket-Driven Branches**: Work on one Jira issue at a time using `<type>/QM-<id>-<short-slug>` (e.g., `chore/QM-7-monorepo-ci`). Never commit feature work directly to `main`. Move the Jira issue to **In Progress** before creating its branch or starting any work on it (including bugs filed mid-sprint and work handed to an agent), and to **Done** only after the change is merged and verified, with an evidence comment.
2. **Conventional Commits**: `<type>(QM-<id>): <imperative summary>` (links commits/PRs to Jira).
3. **Verification Gate**: Before claiming any task is done, run `lint`, `typecheck`, `test`, and `build` after the final edit and observe all checks passing.
4. **Independent Review Gate**: Non-trivial code changes must be reviewed by `sdlc-code-reviewer` (or an independent review subagent) before merge.
5. **Docs & Tracker Sync**: Update `docs/` (and Confluence/Jira via Atlassian MCP or `twg`) whenever contracts, schemas, or ticket statuses change.

See `docs/00-overview/ADLC-Workflow.md` for the full agent pipeline and human-in-the-loop gates.
