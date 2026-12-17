# Queue Manager (`QM`)

A multi-role digital queue and appointment platform designed for clinics, hospitals, salons, and high-footfall service locations — built from scratch using a **One Person Company (OPC) SDLC + Agentic Development Lifecycle (ADLC)**.

## Repository Structure

```text
Queue-Manager/
├── AGENTS.md                          # ADLC root entry point & agent routing rules
├── GEMINI.md                          # Pointer to AGENTS.md for Gemini/Antigravity agents
├── .agents/skills/                    # 8 SDLC persona skills (the single source)
│   ├── sdlc-product-manager/
│   ├── sdlc-ux-designer/
│   ├── sdlc-architect/
│   ├── sdlc-security-privacy/
│   ├── sdlc-fullstack-engineer/
│   ├── sdlc-code-reviewer/
│   ├── sdlc-qa-engineer/
│   └── sdlc-devops-release/
├── .claude/skills/                    # Symlinks to .agents/skills/ for Claude Code
├── .claude/agents/, .codex/agents/,   # Thin per-tool agent definitions (builder, reviewers,
│   .gemini/agents/, .github/agents/   #   verifier); see AGENTS.md §4–§5
├── docs/                              # Confluence-style documentation space (Docs-as-Code)
│   ├── 00-overview/
│   │   ├── ADLC-Workflow.md           # End-to-end agent pipeline & HITL gates
│   │   ├── SDLC-OPC-Playbook.md       # Branching, DoD, DoR, Release Process
│   │   └── Jira-Confluence-Sync.md    # Jira Cloud + Confluence + Docs-as-Code sync
│   ├── 01-product/
│   │   ├── diagrams/UX-flow.drawio    # Source UX flow diagrams (6 flows)
│   │   ├── PRD.md                     # Product Requirements Document & MVP Scope
│   │   ├── Personas-and-Journeys.md   # Primary & Secondary Personas
│   │   └── KPIs-and-Analytics.md      # Success metrics & event tracking plan
│   ├── 02-architecture/
│   │   ├── Tech-Stack-ADR.md          # ADR-001: Expo + Next.js API + Postgres/Prisma
│   │   ├── System-Architecture.md     # System design, RBAC matrix, queue state machine
│   │   └── Database-Schema.md         # Core relational schema (Prisma)
│   └── 03-sdlc-and-jira/
│       ├── Backlog-and-Roadmap.md     # Lean OPC Epics & 4-Sprint Roadmap
│       └── Sprint-1-Plan.md           # Actionable Sprint 1 plan
├── LICENSE                            # MIT License
├── CONTRIBUTING.md                    # Contributor workflow & ADLC conventions
├── CODE_OF_CONDUCT.md                 # Contributor Covenant v2.1
└── .github/
    ├── CODEOWNERS                     # Mandatory review on architecture, CI, & ADLC paths
    ├── SECURITY.md                    # Private vulnerability reporting & SLAs
    ├── dependabot.yml                 # Weekly GitHub Actions (+ npm post-QM-7) updates
    ├── pull_request_template.md       # PR checklist linked to Jira keys & DoD
    ├── ISSUE_TEMPLATE/                # Bug, Story & Security Advisory redirect
    └── workflows/
        ├── ci.yml                     # Baseline CI pipeline (`verify` job)
        ├── pr-check.yml               # Conventional Commit + QM-XX PR title check
        └── codeql.yml                 # CodeQL static security analysis
```

## Tech Stack (ADR-001)

- **Mobile App**: Expo (React Native, TypeScript) (`apps/mobile`)
- **Backend API**: Next.js App Router (`/api/v1/*`, TypeScript) (`apps/api`)
- **Shared Contracts**: Workspace package (`packages/shared`) with Zod schemas & DTOs
- **Database**: PostgreSQL + Prisma ORM
- **Auth & RBAC**: JWT Bearer auth supporting `SERVICE_PROVIDER`, `OPERATOR`, `USER` roles
- **Real-Time & Notifications**: SSE / Smart Polling + Expo Push / SMS / WhatsApp (`NotificationProvider`)
- **Hosting & CI**: GitHub Actions + Vercel/Railway + Expo EAS Build

## Local Development

```bash
npm install
npm run build --workspace=@qm/shared
npm run db:generate --workspace=@qm/api   # needs no database and no DATABASE_URL
```

**Set `DATABASE_URL` before any Prisma command that touches a database** (`db:migrate`, `db:deploy`, `db:seed`, `prisma migrate reset`, `prisma db push`, `prisma studio`). Put it in `apps/api/.env` (copy the line from `.env.example`) or set it in the shell for that one command. There is no default database: without it these commands stop with `DATABASE_URL is not set` and touch nothing (`QM-117`). Check which database it names before running `migrate reset`, which wipes it.

```bash
cp .env.example apps/api/.env             # then edit DATABASE_URL to the database you mean
npm run db:deploy --workspace=@qm/api     # apply the migrations in this checkout
# or, for one command only:
DATABASE_URL="postgresql://postgres:postgres@localhost:5432/queue_manager?schema=public" npm run db:deploy --workspace=@qm/api
```

### A local database that has a migration from an unmerged branch

Prisma 7 doesn't flag it: `prisma migrate status` and `migrate deploy` say the database is up to date even though it has a migration this checkout doesn't, and the database keeps that branch's tables and columns. To see it, compare `SELECT migration_name FROM "_prisma_migrations" ORDER BY migration_name;` with the folders in `apps/api/prisma/migrations`. Two ways back to the migrations on `main`:

- **Start over (loses the local data):** from `apps/api`, with `DATABASE_URL` naming that local database, run `npx prisma migrate reset`. It drops the database, applies the migrations in this checkout and runs the seed (set `SEED_DEMO_PASSWORD`: the seed refuses to run without it, and accepts the public `.env.example` value only for a local database, QM-175).
- **Keep the data:** undo what that migration did by hand (its `migration.sql` on the other branch says what it created or changed), then remove its row so Prisma forgets it: from `apps/api`, `echo "DELETE FROM \"_prisma_migrations\" WHERE migration_name = '<folder name of the migration>';" | npx prisma db execute --stdin` (it uses the same `DATABASE_URL`). Then run `npm run db:deploy --workspace=@qm/api`. If that branch merges later, its migration applies again normally.
