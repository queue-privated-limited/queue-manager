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

**Still checked by hand or by an agent:** everything in the Android app beyond the Android suite's two
journeys (below): the Android build and over-the-air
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

## Android suite (`QM-145`)

Maestro flows in [`.maestro/`](../.maestro) drive the Android app the way the web suite drives the web
app: by visible text and accessibility labels (the QM-77 and QM-141 labels TalkBack reads), never by
screen coordinates. They run against **dev**, on the installed dev build (`com.queuemanager.app`, EAS
profile `dev`, channel `dev`) on a connected phone or an emulator. Nothing here runs in `npm test`
or the gate, which run only the runner's offline unit tests.

| Flow | Journey | Account |
| --- | --- | --- |
| `visitor-join-leave.yaml` | A visitor signs in, searches for the run's clinic, joins, sees the ticket (token 1, "0 people ahead of you") and leaves, then signs out | the suite's own visitor (`QM-200`) |
| `desk-walk-in-no-show-undo.yaml` | The desk signs in, picks the run's location, issues two walk-ins, calls next (token 1 is "In progress"), marks token 2 a no-show, takes it back with Undo (token 2 is back in line), completes token 1, then starts and completes token 2, then signs out | the demo front desk, assigned to the run's own location (as in `QM-155`) |

`subflows/` holds the steps the flows share (sign in, sign out, issue a walk-in, find a row); they never run on
their own.

### Run it

Needs `adb`, Maestro (`brew install mobile-dev-inc/tap/maestro`, Java 17+; ADLC-Workflow.md section
4), and the dev build installed on one phone (USB debugging on) or emulator. With several connected,
set `ANDROID_SERIAL`.

**On an emulator**, set the keyboard up once per virtual device. Otherwise Google's keyboard can open
as a floating stylus bar with a "Try out your stylus" tutorial over the app, and the flows' Back key
(`hideKeyboard`) closes the app instead of the keyboard (seen on Android 16 with `hw.keyboard=yes`):

```bash
adb shell settings put secure stylus_handwriting_enabled 0
adb shell settings put secure show_ime_with_hard_keyboard 1
adb shell am force-stop com.google.android.inputmethod.latin
```

```bash
# The demo password comes from your .env.dev.local, inside the command, never echoed:
E2E_DEMO_PASSWORD="$(grep -E '^DEV_SEED_DEMO_PASSWORD=' .env.dev.local | cut -d= -f2-)" \
E2E_API_URL=https://api.dev.shubham-yadav.in/api/v1 \
npm run e2e:android
```

`npm run e2e:android` (`src/android/runAndroid.ts`):

1. picks the device and checks the installed app is the dev build (channel `dev` in its manifest; the
   preview and production builds have the same id but call production), before touching dev; deletes earlier runs'
   folders under `e2e/maestro-results/` at least an hour old (a run that was killed never cleaned
   its own; a younger one may be another device's run going on now);
2. sets up as the web suite's global setup does, with its own run id `android-<random>`: two
   locations at Aarey Hospital, `E2E android-<id> visit` and `E2E android-<id> desk` (fresh queues,
   so the tickets are tokens 1 and 2), the demo front desk assigned to the desk one, the suite
   visitor's other tickets cancelled, and `E2E ` leftovers at least 45 minutes old deleted;
3. runs `maestro test -e VISIT_LOCATION=... .maestro/` in the run's folder, with the password only
   in Maestro's environment as `MAESTRO_PASSWORD` (never on its command line),
   `MAESTRO_CLI_NO_ANALYTICS=1` and the update check off, printing Maestro's output with the
   password replaced;
4. always deletes the run's locations (their walk-ins go with them), then cleans and scans what
   Maestro wrote in `e2e/maestro-results/<run id>/` (git-ignored), which a run an hour or more later deletes.

It exits 1 if a flow fails, the teardown fails or a secret is left in the results. Ctrl-C, a
closed terminal or SIGTERM stops Maestro (or keeps it from starting) and the runner still tears
down, cleans and scans. Each flow ends by signing out; a run that stopped half-way leaves an account
signed in, and the next run's sign-in signs it out first. Afterwards, sign the phone back in as
whoever used it (testers use the demo visitor). The flows never clear the app's data
(`clearState`): that would also drop the dev channel's downloaded update, and the next launch would
run the build's older bundle. On your own phone, turn on Do Not Disturb first: a failure's
screenshot shows the status bar and any notification.

Two Android runs (on two devices) or a web and an Android run can go on at the same time: each
keeps the other's recent `E2E ` locations and an Android run keeps result folders younger than an
hour, but they share the suite's visitor and demo desk, so a failure from both at once is worth a
re-run.

### Passwords (`QM-143`)

- The flows type the password only as `inputText: ${MAESTRO_PASSWORD}`, in `subflows/sign-in.yaml`,
  after checking the password field has focus and emptying it without reading it. It is never in the
  YAML, and the flows take no screenshot, recording or screen dump (a unit test holds every flow to
  this).
- The password never goes on Maestro's command line (`maestro test -e PASSWORD=...`): any process
  on the machine or CI runner can read a command line (`ps`, `/proc/<pid>/cmdline`). Maestro reads
  every `MAESTRO_*` variable in its environment as a flow variable, and an environment is readable
  only by the same user (and root). The runner builds Maestro's environment from a short allowlist
  (`PATH`, `HOME`, `JAVA_HOME`, the Android SDK variables and a few more, `maestroEnv` in
  `src/android/maestro.ts`) plus `MAESTRO_PASSWORD`, so no other secret in the caller's environment,
  `E2E_DEMO_PASSWORD` or a CI token, reaches Maestro; unit tests check both.
- Maestro prints `${MAESTRO_PASSWORD}` unevaluated, but its own files hold the value: `commands.json`
  and `maestro.log` record each command with its values filled in, and the log records every flow
  variable, the password included. Maestro 2.13 wrote nothing holding it outside the folders the
  runner names (checked in `~/.maestro/` and `~/Library/Logs/maestro/`, whose zips held empty logs).
  So the runner redacts the password, raw and in every escaping its scan knows (JSON as JavaScript
  and JVM writers do it, XML entities, URL encoding, base64), in every text file Maestro wrote, and
  the artifact scan (`src/scanArtifacts.ts`, the web suite's) then fails the run if any password or
  token is left. Screenshots are scanned but can't be redacted: Maestro takes one only when a step
  fails, and a password field shows dots. If sign-in fails, the flow empties the password field
  before failing, so the failure's screenshot and screen dump hold no typed password. The demo
  password must be at least 8 characters, or the scan couldn't find it.
- Accepted: the password is in Maestro's files, in a git-ignored folder only you can read, from
  when Maestro writes them until the end of the run (or a run an hour or more later, if the runner was killed);
  redaction rewrites a file in place, so the old bytes may stay on the disk until reused. The demo
  password opens only dev's demo accounts; it must never be a production password.

### In CI: a follow-up, not added yet

Designed, not added (see the QM-145 PR): a `workflow_dispatch` job on `ubuntu-latest` (free for this
public repository) in the `dev` environment that downloads the latest finished `dev`-profile APK
from EAS (`eas build:list --platform android --build-profile dev --status finished --limit 1 --json`;
whether those builds include the x86_64 ABI an emulator needs is still to check), boots an API 34
x86_64 emulator with KVM (`reactivecircus/android-emulator-runner`, pinned by commit), launches the
app once to fetch the dev update, then runs `npm run e2e:android` and uploads `e2e/maestro-results/`
(public for 7 days) only if the run's scan passed. About 15 minutes a run (2 to 5 to boot, 1 for the
APK, 5 to 8 for the flows), at no cost. It needs no new secret, but it would use `EXPO_DEV_TOKEN`,
which can publish over-the-air updates to the dev channel, in a job that runs the emulator and
Maestro: it would go only in the download step's `env`, never the job's, and be added to the
runner's redacted and scanned secrets. Whether that token may read builds is unchecked, and the
`dev` environment admits only `main`, so the job can't be tried before it merges. Those are for the
owner to decide first.
