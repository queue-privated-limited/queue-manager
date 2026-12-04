# Queue Manager (`QM`)

A multi-role digital queue and appointment platform designed for clinics, hospitals, salons, and high-footfall service locations — built from scratch using a **One Person Company (OPC) SDLC + Agentic Development Lifecycle (ADLC)**.

## Repository Structure

```text
Queue-Manager/
├── AGENTS.md                          # ADLC root entry point & agent routing rules
├── GEMINI.md                          # Pointer to AGENTS.md for Gemini/Antigravity agents
├── .agents/skills/                    # 7 independently reviewed SDLC persona skills
│   ├── sdlc-product-manager/
│   ├── sdlc-ux-designer/
│   ├── sdlc-architect/
│   ├── sdlc-fullstack-engineer/
│   ├── sdlc-code-reviewer/
│   ├── sdlc-qa-engineer/
│   └── sdlc-devops-release/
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
