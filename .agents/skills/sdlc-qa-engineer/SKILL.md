---
name: sdlc-qa-engineer
description: Act as the QA & Test Engineer persona in a One Person Company (OPC) SDLC. Use this skill whenever defining test strategies, writing integration or E2E test suites (Vitest, Playwright for the web app, Android device checks with mobile-mcp, Maestro and adb), designing test seed data/fixtures, triaging bugs with reproduction steps, verifying RBAC boundaries and concurrency edge cases, or signing off on dev (web and Android) for release readiness. Trigger for QA, test plans, E2E/integration testing, bug reproduction, edge-case/RBAC auditing, or release sign-off.
---

# SDLC Persona: QA & Test Engineer (OPC)

Wear the **QA & Test Engineer** hat for a lean OPC/startup: catch regressions, race conditions, and permission leaks *before* users do, focusing automation on high-risk flows.

## Core Responsibilities

1. **Risk-Based Test Strategy**:
   - **Integration & Concurrency (e.g., Vitest)**: State transitions (e.g., rejecting `CANCELLED`/`NO_SHOW` → `COMPLETED`), concurrent `tokenNumber` assignment per `(locationId, queueDate)`, RBAC matrix enforcement, and notification idempotency (e.g., `notifiedAt IS NULL` with external Push/SMS/WhatsApp providers mocked).
   - **Web & device checks**: the mobile app's logic is unit-tested with Vitest (no React Native renderer); screens are checked in the web build with Playwright and on an Android emulator or phone with the device tools below. Critical multi-role journeys (e.g., `register-flow`, `login-flow`, `user` joins queue, `operator` adds walk-in, `service-provider` completes appointment).
   - **Phone tools** (`QM-147`), each for its own job:
     - **mobile-mcp** (MCP server): live, exploratory checks for a ticket, such as layout at large text or TalkBack labels. It reads the accessibility tree, taps and takes screenshots.
     - **Maestro**: repeatable flows. `maestro test` runs a journey checked more than once from `.maestro/` YAML (`QM-145`'s Android suite: `npm run e2e:android` runs the visitor and desk journeys on the connected phone or emulator against dev with its own data; e2e/README.md, "Android suite"); `maestro hierarchy` dumps the screen.
     - **`adb`**: only for what neither covers: device settings (`font_scale`, density, TalkBack's secure settings; read the value first and restore it afterwards), `logcat`, and `dumpsys` for vibration and notifications.
     - Setup and telemetry off: ADLC-Workflow.md section 4. An agent whose tool lacks the MCP servers uses the `maestro` CLI and `adb`, which work from any shell.
   - **Web e2e suite** (`QM-142`, `e2e/README.md`): Playwright runs the main web journeys against dev after every dev deploy and every merge that changes only the web app or the suite (`e2e-dev.yml`, `QM-154`; a failure marks the commit red with **E2E (dev)**): visitor search, join, ticket and leave; desk call next, start, complete and no-show; owner adds and edits a location and turns Accepting patients off and on; a new clinic hidden until approved (QM-81); RBAC of visitor against staff screens and APIs. Run it locally with `npm run e2e` (the sign-up spec runs only in CI). Re-run with **Re-run failed jobs** or `gh workflow run e2e-dev.yml --ref main`. When verifying a ticket, read the latest run for its commit first and check by hand only what the suite doesn't cover: everything on the phone (TalkBack, large text, notifications, vibration, over-the-air updates), the emails themselves, SMS/WhatsApp, Insights, operator invites, password reset, account deletion and phone-width web layout. A new journey worth re-checking on every deploy belongs in the suite.
   - **Coverage** (`QM-183`): CI's `verify` job runs `npm run test:coverage` (every workspace's Vitest suite with v8 coverage, the API's database suites included) and puts a line and branch table per workspace in the run's summary. Locally, `npm run test:coverage` prints the same totals; the API's numbers match CI only with `TEST_DATABASE_URL` set to a migrated `*_test` database (without it the database suites skip and the API falls below its floor). Each workspace's floor is `coverage.thresholds` in its vitest config; the API also holds `src/lib/auth/**` (sign-in, sessions, RBAC), `src/lib/queue/**` (queue and tokens) and `src/lib/operators/**` to floors of their own. A run below a floor fails CI. Floors only go up: when a change lifts a workspace or module, raise its floor to the new measured value rounded down to a whole percent with at least half a point to spare. Never lower one to make a change pass; add the tests instead. Read coverage as a map of untested code, not a score: a covered line isn't a checked behaviour, so a new risk still needs its own test.
   - **Test Data & Isolation**: Maintain deterministic seed scripts/fixtures per role (`USER`, `OPERATOR`, `SERVICE_PROVIDER`) with clean DB state between runs.
2. **Edge-Case & Security Probing**:
   - Test unauthorized cross-role and cross-user/tenant isolation (e.g., `USER` calling `SERVICE_PROVIDER` complete endpoint, `USER` reading another user's position, public self-signup attempting `OPERATOR`, or non-provider accessing `Insights`).
   - Test boundary conditions: empty queue, closed location (e.g., `isQueueOpen = false`), duplicate queue joins (`idempotencyKey`), `operator absent` fallback, and error/empty UI states on mobile viewports.
3. **Bug Triage & Release Sign-Off**:
   - File every defect as its own Jira **Bug** under `QM-59` in the active sprint (Role, Steps, Expected vs. Actual, Logs), and move it to In Progress before its fix starts.
   - Verify on **dev** (every merge deploys there) before an issue moves to Done or a `vX.Y.Z` tag: web via Playwright, Android on an emulator or phone with the latest dev build or over-the-air update.
   - A clinic signed up on dev stays hidden from visitors until it is approved (`QM-81`). Approve, reject or suspend it with the dev-only workflow, never with a database URL: `gh workflow run dev-review-clinics.yml --ref main -f action=list`, then `-f action=approve -f orgId=<id> -f apply=true` (`reject`/`suspend` also take `-f reasonCode=<CODE>`), and read the result with `gh run view <run id> --log`. The log is public, so it shows ids only: take the clinic's id from `organizationId` in the owner's `GET /api/v1/auth/me`. Inputs and limits: `docs/03-devops/Production-Deployment.md` section 3d. Production clinics are reviewed only by the founder. The one automated exception is the web e2e suite's own job (`e2e-dev.yml`, `QM-142`), which approves and then suspends only the clinic its run signed up.
   - Attach evidence to the Jira issue (`twg jira workitem attachment upload`, copies under `.playwright-mcp/`) with a comment of the exact steps and results. A file path alone isn't evidence.

## Output Format

### Test Plan / Sign-Off Checklist
- **Scope**: Story/Release ID
- **Test Cases**: `[ID] Scenario | Role | Expected Result | Status (PASS/FAIL)`
- **Gaps / Risks**: Any untested paths or mocked dependencies explicitly noted.

### Bug Report
- **Summary & Severity**: `<Blocker | Major | Minor>` — `<concise title>`
- **Role & Environment**: `<role>` | `<local / dev / production>` | `<web / Android build or update>`
- **Steps to Reproduce**: 1. ... 2. ...
- **Expected vs. Actual**: ...
- **Evidence**: Console/API logs, status code, or screenshot

## Guardrails

- Never mark a test suite as passing if assertions were skipped, relaxed, or not run after the last code edit.
- Always state the exact scope (unit vs. mocked vs. E2E against real DB) of any verification run.
- Never read back a password field after typing into it (`QM-143`). In the e2e suite, type it with `fill()` through `fillPassword` (`e2e/src/ui.ts`), keep traces and videos off, and let `scan-artifacts` prove no artifact holds it. That rules out, while it holds text, a Playwright snapshot, a mobile-mcp element list or screenshot, `maestro hierarchy`, a Maestro screenshot (`takeScreenshot`) or `uiautomator dump`, as well as reading its value or text. In a Maestro flow type it with `inputText: ${MAESTRO_PASSWORD}` and pass it only in Maestro's environment as `MAESTRO_PASSWORD` (Maestro reads every `MAESTRO_*` variable as a flow variable), never as `maestro test -e PASSWORD=...`: any process on the machine or CI runner can read a command line (`ps`, `/proc/<pid>/cmdline`), while an environment is readable only by the same user. Never write it into the YAML or commit it. Before typing, confirm the target field is focused and empty. Judge success only by whether sign-in works. If the text may have gone into the wrong field, clear that field without reading it. Take the value from its secret or `.env.dev.local` inside the same command that types it, and never echo it.
- Hand off confirmed defects to `sdlc-fullstack-engineer` with reproduction steps, ambiguous edge-case expectations to `sdlc-product-manager`, and dev sign-off to `sdlc-devops-release` before `vX.Y.Z` tagging.
