# OPC SDLC Playbook — Queue Manager (`QM`)

> **Confluence Equivalent**: Space `QM` → `OPC SDLC Playbook`

Operating as a **One Person Company (OPC) / Early-Stage Startup** means you wear every hat (Product, Design, Engineering, QA, DevOps). The SDLC must be **lightweight enough to avoid bureaucracy**, yet **structured enough to prevent regressions, scope creep, and security gaps**.

---

## 1. Branching & Commit Strategy

Use **Trunk-Based Development (TBD)** with short-lived feature branches:

- **`main`**: Always deployable. Protected branch (requires CI `verify` pass before merge).
- **Feature / Fix branches**: `<type>/QM-<id>-<short-slug>`
  - `chore/QM-7-monorepo-ci`
  - `feat/QM-8-prisma-schema`
  - `feat/QM-9-auth-rbac`
- **Commit Messages** (Conventional Commits + Jira key):
  - Format: `<type>(QM-<id>): <imperative summary>`
  - Example: `feat(QM-9): add role-based RBAC guard`

---

## 2. Sprint Cadence (1-Week Sprints)

- **Sprint Length**: 1 week.
- **WIP Limit**: Max **2 stories in progress** at any time (e.g., 1 feature + 1 infra/doc).
- **Weekly Ritual (30 mins)**:
  1. Review `QM` Sprint Board (`To Do` → `In Progress` → `Done`).
  2. Update `docs/` and Confluence if architecture or scope changed.
  3. Tag a release if Sprint Goal is met.

---

## 3. Definition of Ready (DoR)

Before moving a Jira Story from **Backlog** to **Sprint (`To Do`)**:
- [ ] Clear user story linked to an Epic (`QM-1`..`QM-5`).
- [ ] Acceptance criteria defined (happy path + key edge cases + RBAC).
- [ ] UX flow or wireframe referenced (`docs/01-product/diagrams/UX-flow.drawio`).
- [ ] Dependencies identified and estimated (`S/M/L` or Story Points).

---

## 4. Definition of Done (DoD)

Before moving a Jira Story to **Done**:
- [ ] Code implemented on a `QM-<id>` branch and merged to `main` via PR.
- [ ] Unit/integration tests added and passing; CI `verify` job green (`lint`, `typecheck`, `test`, `build`).
- [ ] Independent code review completed (`sdlc-code-reviewer`).
- [ ] Relevant `docs/` updated (API/Schema/PRD) if behavior changed.
- [ ] Verified in staging/preview environment and Jira ticket transitioned to `Done`.

---

## 5. Release Process

1. **Versioning**: Semantic Versioning (`vMAJOR.MINOR.PATCH`), starting at `v0.1.0` for MVP.
2. **Release Checklist**:
   - All Sprint `Done` criteria met and `sdlc-qa-engineer` sign-off complete.
   - Database migrations verified against staging (`prisma migrate deploy`).
   - Smoke test of core flows (`register-flow`, `login-flow`, `user`, `operator`, `service-provider`).
   - Git tag created: `git tag -a v0.1.0 -m "Release v0.1.0: MVP Core"`.
3. **Changelog**: Auto-generated from Conventional Commits (`feat:`, `fix:`).
