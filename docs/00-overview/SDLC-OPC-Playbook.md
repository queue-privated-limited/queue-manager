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

## 2. Sprint Cadence (1–2 Week Sprints)

- **Sprint Length**: 1–2 weeks, around a single Sprint Goal.
- **WIP Limit**: Keep **4 issues in active implementation** (`In Progress`), never more, until the sprint has no startable work, each on its own branch and git worktree, taken only from the active sprint, never the backlog. Issues that are only waiting go to `On Hold` and don't count. An issue that can't merge yet (for example, it must ship in a later release) is still built now; its branch waits without a PR and the issue goes to `On Hold`. PRs are raised one at a time: only one PR is open, it opens up to date with `main`, and it merges as soon as it is green (AGENTS.md §3.10).
- **Jira Lifecycle**: `To Do` → **`In Progress` before any branch, code or agent work starts** → (`On Hold` while only waiting, with a comment saying what for, then back to `In Progress`) → `Done` only after merge and verification (see DoD). Defects found during the sprint become their own Bugs under `QM-59` in the active sprint, before their fix starts.
- **Weekly Ritual (30 mins)**:
  1. Review `QM` Sprint Board (`To Do` → `In Progress` → `Done`, with `On Hold` for waiting issues).
  2. Update `docs/` and Confluence if architecture or scope changed.
  3. Propose a release when the Sprint Goal is met; the owner says "tag" to cut it.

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
- [ ] Coverage at or above every floor (QM-183). CI's `verify` job runs the tests with coverage (`npm run test:coverage`) and fails when a workspace, or one of the API's critical modules (`src/lib/auth/**`, `src/lib/queue/**`, `src/lib/operators/**`), drops below the floor in its vitest config (`coverage.thresholds`); the run's summary shows lines and branches per workspace. A floor only goes up: when a change lifts coverage, raise the floor in the same PR to the new value rounded down to a whole percent with at least half a point to spare. Never lower a floor to pass; add tests. The QA skill (`.agents/skills/sdlc-qa-engineer/SKILL.md`) says how to read the numbers.
- [ ] Independent code review completed (`sdlc-code-reviewer`).
- [ ] Relevant `docs/` updated (API/Schema/PRD) if behavior changed.
- [ ] Verified on dev after the merge (web via Playwright, Android on an emulator or phone where the change touches the app), with an evidence comment and screenshots attached to the Jira issue; then the issue transitioned to `Done`.
- [ ] Changelog entry added as `changes/QM-<id>.md` (not in `CHANGELOG.md`), and the issue's fix version set to the upcoming release.
- [ ] For a Bug: its **Root cause analysis** field (`customfield_10044`) filled with the cause, why it wasn't caught earlier, and the change that stops it recurring. Jira refuses Done on a Bug without it (AGENTS.md §3.3).

---

## 5. Release Process

1. **Versioning**: Semantic Versioning (`vMAJOR.MINOR.PATCH`), starting at `v0.1.0` for MVP.
2. **Release Checklist**:
   - All Sprint `Done` criteria met and `sdlc-qa-engineer` sign-off complete.
   - Database migrations already applied on dev by `Migrate & Deploy`, and dev healthy on the release commit.
   - No open Dependabot PR older than a week (`gh pr list --author app/dependabot --state open`): each is merged or closed with a reason. Expo-pinned packages move only with `npx expo install --fix` (`.github/dependabot.yml`, QM-158).
   - Smoke test of core flows (`register-flow`, `login-flow`, `user`, `operator`, `service-provider`).
   - Git tag created on the owner's "tag": `git tag -a vX.Y.Z -m "Release vX.Y.Z: <summary>"`. The tag run migrates and deploys production after the owner approves the `production` environment (`docs/03-devops/Production-Deployment.md` §3).
   - Jira version `vX.Y.Z` marked released.
3. **Changelog**: `CHANGELOG.md` (Keep a Changelog). Each PR adds its entry as a fragment, `changes/QM-<id>.md` (a section line, a blank line, the entry; `changes/README.md`), so parallel PRs don't conflict (QM-177). The release PR, titled `chore(QM-<id>): prepare release vX.Y.Z ...`, runs `node scripts/collect-changes.mjs vX.Y.Z <YYYY-MM-DD>`, which moves `[Unreleased]` and every fragment under the new version and deletes the fragments. The PR Hygiene `changelog` job fails any other PR that changes `CHANGELOG.md`.
