# ADLC Workflow — Agentic Development Lifecycle (`QM`)

> **Confluence Equivalent**: Space `QM` → `ADLC Workflow`

The **Agentic Development Lifecycle (ADLC)** operationalizes our OPC SDLC so a solo founder can orchestrate specialized AI agents across every stage—from Jira ticket pickup to production release—with deterministic quality gates.

---

## 1. End-to-End Agent Pipeline

```text
[1. Jira Ticket (QM-XX)]
   │  (sdlc-product-manager: DoR check, Acceptance Criteria)
   ▼
[2. Design & Spec Gate]  ──(if UI/UX)──▶ [ sdlc-ux-designer ] (Mermaid + 4 UI states + a11y)
   │                     ──(if API/DB)─▶ [ sdlc-architect ]   (Schema + /api/v1/* + RBAC)
   ▼
[3. Implementation]      ──▶ [ sdlc-fullstack-engineer ]
   │                         Branch: <type>/QM-<id>-<slug>
   │                         Vertical slice + story unit tests + lint/typecheck/test/build
   ▼
[4. Independent Review]  ──▶ [ sdlc-code-reviewer ] (fresh-eyes diff + security/RBAC audit)
   │                         Verdict: Approve | Request Changes
   ▼
[5. QA & Release Gate]   ──▶ [ sdlc-qa-engineer ]     (E2E/concurrency/seed verification)
   │                     ──▶ [ sdlc-devops-release ] (CI verify, staging migrate, SemVer tag)
   ▼
[6. Sync & Close]        ──▶ Transition Jira QM-XX -> Done + sync docs/ to Confluence
```

---

## 2. Human-in-the-Loop (HITL) Checkpoints

The solo founder acts as **Product Owner & Release Approver** at 3 lightweight gates:
1. **Sprint Commitment**: Approve Sprint scope in Jira (`To Do` → Active Sprint).
2. **Architecture / Schema Changes**: Approve new ADRs (`docs/02-architecture/ADR-XXX-*.md`) or breaking migrations.
3. **Production Release**: Approve `vX.Y.Z` tag & production deploy after `sdlc-qa-engineer` sign-off.

---

## 3. Tooling Layer for Agents

| Capability | Primary Tool | Fallback / Notes |
| :--- | :--- | :--- |
| **Jira Issues, Sprints, Boards** | Atlassian Remote MCP / `twg jira` | Keep titles clean (no `[S1.x]` prefixes); use native Epics & Sprints |
| **Confluence Docs** | Atlassian Remote MCP (`live_doc`) | `docs/` in Git is source of truth; sync milestones to `QM` space |
| **Git & PRs** | `git` + `gh` CLI | PR template enforces DoD & `QM-XX` traceability |
| **Skill Discovery** | `.agents/skills/sdlc-*/SKILL.md` | Routed via `AGENTS.md` / `GEMINI.md` |

---

## 4. Agent Environment Setup (Pre-Work Checklist)

Before an AI agent starts work on `Queue-Manager`, ensure the local environment has:

1. **Repo SDLC Skills** *(auto-discovered)*: `.agents/skills/sdlc-*` (7 persona skills).
2. **Global Stack Skills**:
   ```bash
   npx -y skills@latest add expo/skills --skill '*' -g -y
   npx -y skills@latest add prisma/skills --skill '*' -g -y
   ```
3. **Antigravity (`agy`) Plugins**: `typescript-lsp`, `vercel`, `railway`, `code-review`, `security-guidance`, `superpowers`, `commit-commands`, `context7`.
4. **Atlassian & GitHub Connectivity**:
   - `gh auth status` authenticated for `queue-privated-limited/queue-manager`.
   - `atlassian` MCP (`npx -y mcp-remote https://mcp.atlassian.com/v2/mcp`) + `twg` CLI (`twg login`, `twg upkeep enable`, `twg skills install`).
