# Web e2e suite (`QM-142`)

Playwright tests of the web app's main journeys, run against **dev** after every dev deploy by
`.github/workflows/e2e-dev.yml`, and locally on demand. `npm test` (and the gate) runs only this
workspace's offline unit tests (`src/**/*.test.ts`); nothing here reaches dev unless you run
`npm run e2e`.

## What it covers

| Spec | Journey | Accounts |
| --- | --- | --- |
| `visitor.spec.ts` | A visitor searches for a clinic, joins, sees their ticket (token, people ahead) and leaves | the suite's own visitor (`QM-200`) |
| `staff.spec.ts` | The desk issues three walk-ins, then Call next and Complete, Start and Complete, and No-show; the API agrees. Run twice: as the owner and as the front desk (`QM-155`) | demo owner and demo front desk (OPERATOR) of Aarey Hospital |
| `owner.spec.ts` | The owner adds a location in the Clinic tab, edits it, and turns Accepting patients off and on (it leaves and rejoins the public list) | demo owner |
| `rbac.spec.ts` | A visitor sees only the Queue and Profile tabs; every staff API refuses a visitor's token (403) and no token (401). The front desk sees only the Queue and Profile tabs (no Clinic or Insights) and works its queue, and every owner-only API (insights, a location's operators, inviting and removing one, adding, editing and deleting a location) refuses its token (403), while the owner can read insights and the location's operators (`QM-155`) | the suite's own visitor, demo front desk, demo owner |
| `clinic-signup.spec.ts` | A clinic signed up in the web form (Resend test address) is confirmed, adds a location, stays hidden (not listed; joining answers 404) until approved, then is listed; then it is suspended again | a new owner per run. **CI only** |

Each run works on its own data, named `E2E <run id> ...`: two locations the global setup adds to
the demo clinic Aarey Hospital (a fresh queue each, so no spec depends on the seed's walk-ins or
what a tester left), the location `owner.spec.ts` adds, and in CI the new clinic. The setup also
assigns Aarey Hospital's demo front desk (`desk@aarey-hospital.example`, an OPERATOR of the same
clinic) to the run's desk location through the owner's invite API; the account already has a
password, so that only assigns it (`ASSIGNED`: no email, its sessions kept), and setup fails on any
other answer. The global teardown deletes this run's `E2E` locations (the desk's assignment goes
with its location), and a later run's setup deletes any a failed run left once they are 45 minutes
old. The CI clinic is suspended at the end of its spec; its owner account stays (owners can't
delete their own account), hidden and at a `@resend.dev` address. The demo owner and front desk
and the suite's visitor are only signed in to; the dev seed resets their passwords and roles on
every deploy.

The visitor is the suite's own (`QM-200`): `e2e-visitor@queue-manager-dev.example`, seeded by
`db:seed:dev` with the demo password (`DEV_E2E_VISITOR` in `apps/api/src/lib/dev/devClinics.ts`),
so no new secret. Testers use the demo visitor `visitor@queue-manager-dev.example`, never this
one: the visitor journey expects no ticket but its own, and a ticket anywhere else turns its last
screen into "Other open queues". Setup cancels every active ticket the suite's visitor holds,
except at another run's recent `E2E ` locations.

Each CI run also sends dev's founder-review email about three times (a new clinic, and locations
added to an approved clinic), within its rate budgets (Production-Deployment.md section 3d).

**Still checked by hand or by an agent:** everything on the phone (the Android build and over-the-air
updates, TalkBack, large text, notifications and vibration; QA skill, "Phone tools"), the emails
themselves (the suite confirms sign-ups without reading mail), SMS and WhatsApp alerts, Insights,
operator invites, password reset, account deletion, and the web app's layout at phone widths.

## Run it locally

```bash
npm install
cd e2e && npx playwright install chromium
# The demo password comes from your .env.dev.local, inside the command, never echoed:
E2E_DEMO_PASSWORD="$(grep -E '^DEV_SEED_DEMO_PASSWORD=' ../.env.dev.local | cut -d= -f2-)" \
E2E_BASE_URL=https://app.dev.shubham-yadav.in \
E2E_API_URL=https://api.dev.shubham-yadav.in/api/v1 \
npm run e2e
```

The suite signs in as its own visitor (`QM-200`), which exists on dev once a dev deploy has run
`db:seed:dev` with it; a branch run before that fails at the visitor's sign-in.

`npm run e2e` runs Playwright, then `scan-artifacts`. Only dev or `localhost` URLs are accepted. The
clinic sign-up spec is skipped locally: it needs the dev database, which only the workflow holds,
and people and agents never use it. The script uses POSIX shell syntax: run it on macOS or Linux
(or WSL), not from Windows `cmd`.

A local run and a CI run can go on at the same time (`QM-155`): each run's setup deletes only the
demo owner's `E2E ` locations created at least 45 minutes ago (longer than the `e2e` job's
30-minute timeout), and leaves younger ones, and the suite visitor's tickets there, to the run that
made them. A location with no readable creation time is kept too. A run's teardown deletes only its
own. The two runs still share the demo accounts, so a failure from both at once is worth a re-run
before it is treated as a product defect. The 45 minutes rest on the CI job's 30-minute timeout and
on your clock being close to the server's: a local run paused for longer (`--debug`, `--ui`), or
run on a clock more than about 15 minutes fast, can still delete or lose another run's data. While
a run goes on (or after a failed one, until a later setup cleans up), testers signed in as the demo
front desk see its `E2E <run id> desk` location in their Queue tab.

## Passwords and artifacts (`QM-143`)

- Passwords come only from `E2E_DEMO_PASSWORD` (the `dev` secret `DEV_SEED_DEMO_PASSWORD`). The
  CI sign-up's password is derived from it and the run id. They are typed with `fill()` into an
  empty password field (`src/ui.ts`) and never read back.
- Playwright titles a fill step `Fill "<value>"`, gives a navigation step its URL (a confirmation
  link's token included) as subtitle, and a failed locator assertion attaches a page snapshot
  (`error-context.md`) that reads back every field, a typed password included. So
  `src/redactingReporter.ts`, listed before the HTML reporter, replaces the suite's secrets in step
  titles and subtitles, errors and text attachments, and the config turns off the extra snapshot
  Playwright takes when a test fails (`PLAYWRIGHT_NO_COPY_PROMPT`).
- On CI, Playwright puts the checked-out commit's message in the report's metadata, and a commit
  message once quoted a credentialed postgres URL (`QM-181`). The config turns that off
  (`captureGitInfo`), and the redacting reporter also replaces any credentialed postgres URL, raw
  or URL-encoded, and the dev database URL and its parts raw, JSON-escaped and URL-encoded, in the
  metadata and each test's stdout and stderr too.
- Traces and videos are off: a trace records every typed value and the network's tokens.
  Screenshots are taken only on failure; password fields show dots.
- `scan-artifacts` (`src/scanArtifacts.ts`) then reads every file under `playwright-report/` and
  `test-results/`, inside zips and the report's embedded zip too, and fails on the demo password,
  the run's own passwords and link tokens, any sign-in token (JWT, `Bearer ...`), link token or
  database URL, and the dev database's host, user and password. CI uploads the artifacts only when
  it passes. If it fails locally, delete both folders and don't share them. Each finding names the
  file, the rule and where it matched (a JSON path and byte offset), never the value.

## Reading a failure

1. A failed run marks the deployed commit on `main` with a red **E2E (dev)** status; its link opens the run.
2. The run's summary says which API and web commits dev served.
3. The log lists each test and the failing step with its code frame.
4. Download the `e2e-dev-report-<run>-<attempt>` artifact (kept 7 days), unzip it and open
   `playwright-report/index.html`: each failed test has its error, steps and a screenshot.
5. If **Check the artifacts hold no secret** failed, nothing was uploaded: treat it as a leak in the
   suite and fix the suite before anything else.

Failures that aren't the product:

- **"You can hold up to N tickets at once"**, or **"Other open queues"** where the visitor spec
  expects "Join a queue": the suite's visitor holds tickets at another run's recent `E2E `
  locations (a local and a CI run at the same time), which setup leaves alone. Re-run once the
  other run ends. If the tickets are elsewhere, someone signed in as the suite's visitor
  (`QM-200`): the next run's setup cancels them.
- **Dev did not answer within 10 minutes**: the free dev API or web app didn't come up; check
  Render, then re-run.
- **"Couldn't check that the deploy run deployed this commit; re-run it"**: the `deployed` job
  failed or was cancelled before the suite (QM-171). Re-run the run.

A failure that is a product defect gets its own Jira Bug under `QM-59` (AGENTS.md section 3.3).

## Re-running

- **Re-run failed jobs** on the run's page (the commit's status updates when it finishes), or
- `gh workflow run e2e-dev.yml --ref main`, then `gh run watch`. A dispatch tests what dev serves
  and doesn't change any commit's status.

Suites queue one at a time (the `e2e` job's concurrency group) and GitHub keeps only the newest
waiting one. A suite replaced while it waited is cancelled, and its commit is marked **E2E (dev)**
"cancelled; re-run it"; the next suite tests what dev serves then. A push run that stops in
`changes`, or is still waiting for the web app, isn't in the group, so it can't replace one.

Only `main` can run it: the `dev` environment gives its secrets to `main` only.

## When it runs (QM-154)

Every merge to `main` that can change what the suite tests, or the suite itself, starts it once
(a suite replaced while it waits is cancelled, as above):

- A merge that changes the API's paths (those of "Migrate & Deploy") runs it after that deploy
  succeeds (`workflow_run`). A failed deploy runs no suite. Nor does a deploy run that deployed
  nothing (QM-171): when a newer API change is already on `main`, the run's `dev` job skips its
  deploy and the run still ends "success". The secretless `deployed` job reads that run's jobs and
  skips the suite unless its `dev` job ran the steps "Deploy this exact commit to dev" and "Wait
  until dev serves this commit…" for this commit. The skipped commit gets no **E2E (dev)** status,
  because nothing was deployed to test: the deploy of the newest API change on `main` (which may
  supersede the next one too) runs the suite and marks its commit.
  If the jobs can't be read after three tries, the suite runs anyway (with a warning).
- Before testing, a deploy run's suite waits (at most 10 minutes) until the dev API's
  `/api/v1/health` and the web app's `/version.json` each report the deployed commit **or a newer
  commit that contains it** (GitHub's compare API says `ahead` or `identical`; the same
  `.github/scripts/serves-commit.sh` as the push wait below, which retries a failed call). Later
  merges often redeploy dev while a suite waits, so it rarely serves exactly the deployed commit.
  If that hasn't happened after 10 minutes, it tests what dev serves, with a warning. The run's summary
  lists the deployed commit and the commits the API and web app served. The **E2E (dev)** status
  goes on the deployed commit and, when dev served newer commits that contain it, on those too,
  unless one already has an **E2E (dev)** status of its own (from its own run, which is never
  overwritten, or when that can't be read); if
  dev served anything else, the status's description names it ("dev served API abc1234, web
  def5678").
- A merge that changes only `apps/mobile/**`, `e2e/**` or `e2e-dev.yml` runs it on `push`: the
  workflow waits (at most 15 minutes, then fails) until `https://app.dev.shubham-yadav.in/version.json`
  reports that commit, or a newer one that contains it, then tests it and marks it. If the wait
  fails, the commit is marked **E2E (dev)** failed. Render rebuilds the dev web app for every commit
  to `main` (no `buildFilter` in `render.dev.yaml`), so an e2e-only merge waits for that rebuild
  too. A commit whose message has `[skip render]` or `[render skip]` isn't deployed, so its wait
  fails after 15 minutes.
- A merge that changes both runs it only after the deploy: the push run sees an API path and stops
  in its secretless `changes` job, so the same commit isn't tested twice.
- Anything else (docs only, say) doesn't run it; dispatch it if needed.
