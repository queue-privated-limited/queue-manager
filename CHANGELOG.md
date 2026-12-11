# Changelog

All notable changes to **Queue Manager (`QM`)** are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- **QA can approve clinics on dev without a database credential (`QM-132`)**: since QM-81 a clinic signed up on dev stayed hidden, and only someone holding the dev database URL could approve it. A **Review a dev clinic** workflow (`.github/workflows/dev-review-clinics.yml`, run by hand from `main`) lists, approves, rejects or suspends a dev clinic with `review-clinics`, reading only the `DEV_DATABASE_URL` secret. It is a dry run unless `apply` is ticked, checks its inputs against fixed lists before installing anything, and runs one at a time. The script still refuses under CI, except with `REVIEW_TARGET=dev` against the database whose fingerprint (the SHA-256 of the host and database pg resolves from the URL; `review-clinics fingerprint` prints it) is in the new repository variable `DEV_DATABASE_SHA256`, and refuses a URL whose query could move the connection (`?host=` and the like), so it can't reach production even if the wrong URL is pasted into the secret. In that workflow the dispatch is the confirmation (`--confirm=<orgId>`, refused anywhere else) and audit rows say `by: "dev-workflow"`. Its log is public, so it shows ids, statuses, codes, counts, times and time zones only (no clinic or location names, addresses, categories or emails) and prints neither the database host nor its name; QA find their clinic's id in the owner's `GET /auth/me`. Owner setup and usage: Production-Deployment.md section 3d. No API or database change.
- **A visitor can hold at most 3 active tickets at once (`QM-74`)**: one account could take a place at every open clinic, and clinics past the 10th fell off the live updates. Now a fourth join, at any clinic, is refused with "You can hold up to 3 tickets at once. Leave one to join another." beside the **Join queue** button that was tapped. Waiting, Turn is near and In progress tickets count; finished, cancelled, missed and closed-out ones don't. The cap is per account, checked by the API whatever the network, and two joins sent at the same moment can't both take the last place. Retrying a join that went through still returns its ticket. Desk walk-ins aren't affected, and a desk bringing a missed ticket back is never refused by it. API: `409 ACTIVE_TICKET_LIMIT` from `POST /queue/join` (System-Architecture.md). No database change.

### Fixed
- **The dev Blueprint declares `FOUNDER_REVIEW_EMAIL` (`QM-146`)**: `render.yaml` declared it for the production API since QM-81, but `render.dev.yaml` didn't, so a dev API rebuilt from its Blueprint would silently stop emailing the founder about clinics waiting for review. It is now declared with `sync: false` and no value. A new test (`apps/api/src/test/renderBlueprints.test.ts`) fails when a key in the production API's `envVars` is missing from dev's, except the Twilio and push keys dev never uses, each listed with its reason. Configuration only; no code change.
- **A screen reader reads the people ahead once, as one item (`QM-141`)**: on the visitor's ticket, TalkBack stopped on the bare count "3", then on "people ahead of you", after the token ring had already said "3 people ahead of you". On the phone the row is now one item, "3 people ahead of you" ("1 person", "0 people", as shown); on the web a screen reader still reads its visible text. It stays the live region that announces a change, and on the web now announces the whole "2 people ahead of you" rather than a bare "2". Since the row reads the count, the ring now says only "Token 4. 0% of the wait done." (or "It's your turn or almost your turn."). On the desk, queue and missed rows are read as one item too, "Token 12, Ravi Kumar, Walk-in, 34 yrs, Waiting", instead of a bare "12" first; their buttons stay separate and still name the token. No API or database change.
- **The desk's Now serving / Up next board shows the visitor's whole name (`QM-140`)**: since QM-54 the name was held to one line, so at 200% text size "Meera (demo walk-in)" showed as "Meera (dem...", and two people whose names start the same couldn't be told apart. The name now wraps and shows in full, as in the Live queue rows. At normal size most names still fit on one line. App layout only; no API or database change.
- **The desk's Queue tab no longer says visitors can join a clinic they can't see (`QM-138`)**: QM-135 fixed the Clinic tab, but the desk still said "Open. Visitors can join the queue." and "Reopened. Visitors can join again." while the clinic was pending, rejected or suspended. The desk now reads the clinic's review status from `GET /auth/me` (operators get the status only, as since QM-81) and words its queue status and the message after **Reopen** as the Clinic tab does. It reads the status again on pull-to-refresh, so an approval or suspension shows without reopening the desk. Until the status is read, or if it can't be, the desk keeps the approved wording. No API or database change.
- **Reopen no longer says visitors can join while Accepting patients is off (`QM-137`)**: Reopen doesn't turn the switch on, yet the Clinic tab and the desk both said "Reopened. Visitors can join again." With the switch off it now says "Reopened, but not accepting new patients until Accepting patients is turned on.", whatever the clinic's review status. App text only; no API or database change.
- **`review-clinics suspend` no longer says ticket holders stop seeing the clinic (`QM-136`)**: they don't. Per ADR-007, people already holding today's tickets keep them, their place in line and the location's name, and are still served; they only lose live updates and turn alerts. The preview now says so, and that new visitors can't find or join the clinic. Script output only; no API or database change.

### Security
- **New clinics are hidden from visitors until the founder approves them (`QM-81`)**: anyone could register as a clinic owner and be listed at once, so a fake clinic could collect visitors' names and phone numbers. Now:
  - A newly registered clinic is **Pending review**. Its locations aren't in the visitor list or search, can't be opened, joined or followed live, and send no alerts. Each answers exactly like an id that doesn't exist. Approval makes it visible at once. Clinics that existed before this release are approved, so nothing already listed disappears.
  - While pending, the owner can still add locations, invite staff (5 emailed invites a day until approved) and run the desk. The Clinic tab says "Your clinic is under review; visitors can't see it yet.", and for a rejected or suspended clinic, why, with the reviewer's note. The sign-up screen and the privacy policy say clinic details and the owner's email are reviewed before the clinic is listed.
  - The founder approves, rejects or suspends with a script (`apps/api/scripts/review-clinics.ts`), never through the API. Each decision is written to the audit log, and review fields sent in requests are ignored. The script needs the database URL given explicitly, refuses to run in CI, dry-runs unless told to apply, has the clinic's id or name typed back, and shows every location visitors will see before a decision.
  - The founder is emailed (`FOUNDER_REVIEW_EMAIL`) when a clinic is waiting, and when an approved clinic adds a location or changes a location's name, address or time zone. Each such change is audited with its old and new value. Separate email budgets keep sign-ups from crowding out the location alerts, and the script's `list` also shows every such change, so a dropped email loses nothing.
  - Deleting a clinic owner's account deletes the reviewer's note to them.
  - Database: an expand-only migration (an enum, four columns with a default, an index, the backfill), safe to apply with the previous version running. ADR-007; how the founder runs the script: Production-Deployment.md section 3d.

### Changed
- **Insights times visits from a stored call time (`QM-89`)**: the average wait and average visit were worked out from the status-change audit history, so pruning that history, or a future status change that didn't write its audit row, would have quietly changed them. Each visit now records when it began (`QueueEntry.visitStartedAt`), kept by the database itself on every status change, and Insights reads that. The rules are unchanged: a patient called, marked no-show and called again is timed from the later call, an undone Start from the next call, and reopening a completed visit isn't a new call. Past visits were given the times the audit history recorded, so every number stays the same. Who can see Insights is unchanged. Database: an additive migration (a nullable column, a trigger and a backfill), safe to apply with the app running. Not the same as `calledAt` (`QM-68`), which drives the "it's your turn" signal: KPIs-and-Analytics.md section 3, ADR-006.

### Fixed
- **Any workflow on any branch could publish a production Android update (`QM-139`)**: the one Expo token was a repository secret, so a workflow file pushed on any branch could publish an over-the-air update to the `production` channel, code every phone would run, without the release approval. The EAS build and update workflows now use two Expo robot tokens, each in its own GitHub environment: `EXPO_PRODUCTION_TOKEN` (Release Manager) in `production-release`, version tags only, for `preview` and `production` builds and updates; `EXPO_DEV_TOKEN` (Developer) in `dev`, `main` only, for `dev`. A `preview` or `production` update still waits for the owner's approval once, now in a job that holds no secret; builds and `dev` updates still ask for none. Re-running only the publish job of an approved run skips it; **Re-run all jobs** asks for approval again. `dev` builds and updates now run only from `main`, and `preview` builds only from a release tag. Expo can't limit a token to a project or channel, so the owner also protects the `production` and `preview` channels, which only a Release Manager can then publish to. The workflow secrets test now fails if a workflow names an Expo token outside its environment. Until the owner creates the robots and deletes the repository `EXPO_TOKEN` (Production-Deployment.md section 3b, "Expo tokens"), the jobs fall back to it, so the merge breaks no build or update. No app, API or database change.
- **Production secrets could be read by any workflow on any branch (`QM-134`)**: the production database URL, the production seed password and the Render deploy hooks were repository secrets, so a workflow file pushed on any branch could name them. Each now belongs to a GitHub environment, and every job that reads one names it: `production-release` (version tags only, no reviewer) for the release's preflight, migrate and deploy jobs, and `dev` (`main` only, no reviewer) for the dev deploy and the dev clinic review. A release still asks for the owner's approval twice, as before, and dev deploys ask for none. A new test fails if a workflow names a secret outside a job with its environment, or a secret it doesn't know. Until the owner moves the values and deletes the repository copies (Production-Deployment.md, "GitHub secrets: where each one lives"), the jobs keep reading the repository copies, so the merge breaks nothing. No API or database change.
- **The Clinic tab no longer says visitors can join a clinic they can't see (`QM-135`)**: under the "Your clinic is under review" banner, an open queue still said "Open. Visitors can join the queue.", and the first-location panel said visitors could join once a location was added. The queue status, the message after **Reopen**, the first-location panel and the location-added notice now follow the clinic's review status: an approved clinic keeps today's wording; a pending one says "Visitors can join once your clinic is approved."; a rejected or suspended one says visitors can't see the clinic, so they can't join. An API that doesn't report review status is treated as approved, as the banner does. The desk's Queue tab is unchanged. No API or database change.
- **Reviewer agents read a change from git (`QM-131`)**: the read-only reviewers couldn't open files that existed only in a builder's worktree, since the guard refuses git-ignored paths and `.claude/worktrees/` is ignored, so a reviewer once approved without reading a new test file. The reviewer definitions for every tool and AGENTS.md §4 now say to read a change with `gh pr diff <n>`, `git diff origin/main...<branch>` and `git show <branch-or-sha>:<path>`, never from a worktree path. The guard already allowed those commands and still refuses worktree paths; it is unchanged.
- **Ticket buttons didn't say which clinic they were for, and status text was 12px (`QM-77`)**: a visitor holding tickets at several clinics heard just "Leave queue" or "Stay in the queue" on a screen reader. Each ticket's buttons are now named for the clinic and token, "Leave queue at Apollo Andheri, token 12", including the button that confirms leaving, while still showing the short text. The "Text me when my turn is near" switch names the clinic when only one can be joined, and otherwise says it is for the next clinic joined. Status pills, field hints, field errors and the reconnecting banner go from 12–13px to 14px, the smallest size left in the type scale (the `caption` size is gone), with the same AA-contrast colours.

## [0.9.0] - 2026-12-10

### Added
- **"Update required" for phone apps the service no longer supports (`QM-116`)**: a breaking API change used to leave old installs failing with confusing errors. The phone app now sends its version with every call, and when the owner sets `MIN_APP_VERSION` on the API, an older app covers every screen with **Update required**, a **Get the latest version** button and **Try again** (which also picks up a waiting over-the-air update and restarts on it). The visitor's ticket and sign-in are kept. Apps at or above the minimum are unaffected, the web app never sees the screen, and the version is used for nothing else. Apps from before this release can't report a version and keep working unless the owner also sets `BLOCK_UNVERSIONED_APPS=true`. The button opens `APP_UPDATE_URL`, or the web app until a Play listing exists. All three are API environment variables, changed without a code deploy: Production-Deployment.md section 3c, ADR-005.
- **Over-the-air updates for installed Android apps (`QM-71`)**: a JavaScript-only fix no longer needs a reinstall. Builds from this release on check for an update on every launch and wait at most 3 seconds: a published fix runs from the next launch (or the one after, on a slow connection), and an unreachable update service just opens the current version. Each build takes updates only from this project's EAS Update channel named after its build profile (`dev`, `preview`, `production`), and only updates built for the same native code, so an update that needs a newer build never reaches an older install. Updates are published from **Actions → Mobile EAS Update**: `preview` and `production` only from a release tag and only after the same approval as a release. When a fix ships over the air or needs a new build, and how to roll back, are in Production-Deployment.md (section 3b) and ADR-004. Phones on `0.8.0` or older need one reinstall to start receiving updates.
- **"It's your turn" signal when the desk calls a ticket (`QM-68`)**: with the app open, being called was shown on screen only, so a visitor looking away could miss it. Now, once per call:
  - The phone app vibrates. In a browser, the tab title becomes "Your turn: token N" while the ticket is being called, and a browser notification appears if the visitor allowed them with the new **Notify me when I'm called** button under their waiting ticket (desktop browsers; the browser asks only after that tap, never on page load).
  - A visitor who agreed to alerts and has a phone number also gets a second SMS and WhatsApp message, "it's your turn", after the "turn is near" one. It goes only to the number on their own ticket. With SMS and WhatsApp not configured, nothing is sent and the call goes through as before.
  - Refreshing, reconnecting or reopening the app doesn't signal the same call again; if the desk undoes the call and calls again, the visitor is signalled again. Reopening a completed visit or undoing a no-show doesn't signal.
  - Database: `QueueEntry.calledAt` and `NotificationLog.kind` (`APPROACHING` | `CALLED`), added by an additive migration. `GET /queue/my` returns `calledAt`; `GET /queue/:id/notifications` returns `kind`.

### Security
- **Sign-up didn't check that the person owns the email address (`QM-112`)**: anyone could register someone else's address, which then stayed taken, and an operator invite to an address could only give way to a sign-up once it had lapsed. Now:
  - Sign-up emails a link that confirms the address, valid 24 hours and usable once. The account is created only when the link is opened **and** the password chosen at sign-up is entered, so someone who signs up with another person's address gets nothing from that person's click. Wrong passwords are limited to 5 per sign-up in 15 minutes. Until then the app shows "Check your email" with **Send a new link**, and signing in says to confirm the email first.
  - A sign-up waiting for its link doesn't hold the address. Someone else may sign up with it (each sign-up has its own link, and none replaces another), a clinic may invite it, and whichever is confirmed first gets it. It lapses with its link.
  - A flood of sign-ups for one address stays small: an address holds at most 3 waiting sign-ups and one network stores at most 20 an hour, each emailed once, with the same answer past either. **Send a new link** has its own 3 an hour per sign-up and needs its password, so strangers can't spend it, and it doesn't extend the sign-up. At worst, strangers' sign-ups keep the owner from signing up for 24 hours, until they lapse.
  - A confirmed sign-up cancels an operator invite to the same address that nobody has accepted, even one that hasn't lapsed, and the cancellation is in the audit log. An operator who set a password is never touched.
  - A used, expired or replaced link says what to do next. Answers reveal no more than before about which addresses have accounts: sign-up still says when an address has an account (capped per network, `QM-76`), and a new link is requested with the email and password, with the same answer whatever happened.
  - Existing accounts, and accounts whose holder accepts an operator invite or uses a reset link, count as confirmed.
  - Confirming a sign-up removes the address's other waiting sign-ups, and deleting an account removes any left for its address, so a deleted account can't come back from an old link.

### Changed
- **API (`QM-112`)**: `POST /auth/register` answers `202 { status: "VERIFICATION_SENT", email, message }` and no longer signs in. New `POST /auth/verify-email` (`{ token, password }`) and `POST /auth/resend-verification` (`{ email, password }`). `POST /auth/login` answers `403 EMAIL_NOT_VERIFIED` only when the address has no account and the password matches a sign-up waiting for its link; it doesn't read `emailVerifiedAt`, which is recorded for later use (accounts exist only once confirmed). Migration `20261209131311_add_email_verification` (expand-only) adds `User.emailVerifiedAt`, backfilled for existing accounts, and the `PendingSignup` table. App builds from before this release can't finish a sign-up in the app: their sign-up screen shows "No connection" on the new `202`, and their sign-in screen shows "email and password don't match" on the `403`. The account is still created from the emailed link, and they can then sign in. Installed Android builds that have over-the-air updates (`QM-71`) get the fixed screens with the next update; older installs need a reinstall.
- **Agent tooling and secret files (`QM-122`)**: the persona skills are now visible to Claude Code (`.claude/skills`), and four agent definitions (builder, verifier, code reviewer, security reviewer) exist for Claude Code, Codex, Gemini CLI and GitHub Copilot; Cursor reads the Claude ones. The two reviewers can only read inside the repository, never secret or git-ignored files, enforced by `.claude/hooks/reviewer-guard.sh`. `.gitignore` now also covers every `.env*` file except `.env.example`, plus `.npmrc`, `credentials.json` and key and keystore files, so they can't be committed. Details in AGENTS.md sections 4 and 5.

### Fixed
- **Migration backfill test could see other suites' users (`QM-125`)**: `apps/api/src/lib/auth/pendingSignup.db.test.ts` ran the `add_email_verification` backfill on the shared test database and read back every `legacy_` user, so a user another suite was holding at the time could appear in its result, and its `UPDATE` locked other suites' rows until rollback. The statement and the read now run against a temporary `"User"` table that shadows the shared one inside the test's transaction. Test-only; the migration itself was correct.
- **Email confirmation tests failed on a busy machine (`QM-126`)**: `apps/api/src/app/api/v1/auth/email-verification.test.ts` had the same problem as `QM-124`, with about 80 production-cost scrypt checks in one test under a 30 s override. Under CPU load, all 20 runs failed: tests timed out, and leftover requests from a timed-out test showed up in the next test's password check count (5 or 6 instead of 3). The low-cost scrypt from `QM-124` now lives in one test helper, `apps/api/src/test/lowCostPasswordHash.ts`, used by both test files. The override is gone, and the two files passed 50 runs in a row under the same load. The app is unchanged.
- **Login rate-limit tests failed on a busy machine (`QM-124`)**: two tests in `apps/api/src/app/api/v1/auth/routes.test.ts` hashed passwords with real scrypt, about 50 ms a check, and every login does 3 checks since `QM-112`. Under CPU load the 12-login test ran past its 5 s timeout. Vitest doesn't stop a test that times out, so its remaining logins ran on into the next test and reserved or refunded slots in that test's freshly reset rate limiter, which then answered 429 one attempt early or 401 one attempt late. The file now runs the same scrypt at 1/64 of the production cost (N=256 instead of 16384; the production cost is still tested in `auth.test.ts`): the two tests take well under their timeouts, and passed 50 runs in a row under the same load. The app is unchanged.
- **Screens behind "Update required" could still be reached (`QM-119`)**: on Android, TalkBack and touch could still reach the screens behind the screen (the queue's "Try again", "Sign out", the tabs). While it shows, the screens behind are now hidden and take no touches, it is a modal dialog for TalkBack, VoiceOver and browsers, and the slow-server banner isn't shown over it. Try again brings the screens back, loaded afresh, as before. Web-UX-Spec section 8.
- **"Update required" didn't show for the first refused calls after opening the app (`QM-118`)**: on the phone, the queue screen showed "Couldn't load your queue" and the screen appeared only on a later call. The app learned of a refused call by reading a copy of the response body, which can fail on the phone, and the failure was silently ignored. It now goes by the `426` status alone and takes the link from a new `X-App-Update-Url` response header, so the first refused call shows the screen. ADR-005.
- **Prisma commands used a local database when `DATABASE_URL` was unset (`QM-117`)**: `apps/api/prisma.config.ts` fell back to `localhost:5432/queue_manager`, so `prisma migrate deploy`, `migrate reset`, `db push` and the other commands that connect acted on that database without saying so (`migrate reset` would have wiped it). There is no default any more: without `DATABASE_URL` they stop with "DATABASE_URL is not set" and touch nothing. `prisma generate` (CI, the API's Docker build, `npm run db:generate`) still runs without it. Set it in `apps/api/.env` or the shell before migrating; the README's "Local Development" says how, and how to bring a local database that has a migration from an unmerged branch back to `main`.
- **A corrected field kept its error (`QM-114`)**: after a failed save or submit, a field's error stayed under it even once the value was fixed, until the next try, so a valid entry looked wrong. Typing in a field now clears that field's error at once, on sign-in, sign-up, forgot and set-new password, Profile (phone and delete account), and the clinic and operator forms. Other fields' errors, and a message about the whole form, stay until the next submit, which checks everything again. On Profile, editing the phone also clears "Phone number saved."
- **A phone edit made while saving was lost (`QM-115`)**: on Profile, changing the phone number while Save phone said "Saving…" was undone when the save finished: the field went back to the number being saved and "Phone number saved." read as if the new number was saved. The edit is now kept, and the message names the number that was saved and asks to press Save phone again for the new one. "Phone number saved." shows only when the field holds the saved number.
- **A busy waiting room could lock everyone out of the clinic list (`QM-102`)**: every phone holding a ticket re-read the clinic list on every queue update at its clinic, and the list allows 600 requests a minute from one network address. About 60 phones on one waiting-room Wi-Fi in a fast-moving queue could use that up, and then opening or searching the list showed "Too many requests" for everyone there. A burst of queue updates now re-reads the list once at once and then at most once every 15 seconds per phone (longer for a list grown past 100 rows with Show more, 15 seconds per page), so the last update is still shown within 15 seconds and 100 phones on one address send at most 400 a minute. Joining or leaving a queue still re-reads the list straight away. The limit itself is unchanged.
- **Desk chimed for visitors who joined during a disconnect (`QM-108`)**: when the desk's live connection came back, its catch-up read of the queue could be replaced by a desk action's reload (walk-in, Call next, Refresh) and then by a live update's read. No catch-up ever landed, so the desk chimed and announced "New visitor" for everyone who had joined while it was offline. The first read to land after a reconnect now counts as the catch-up and never chimes; a visitor who joins after it still chimes once.

## [0.8.0] - 2026-12-09

### Fixed
- **Screen readers called buttons "busy" after they finished loading (`QM-94`)**: with TalkBack on, Sign in, Send reset link, Save phone, Call next and every other button that shows a spinner kept saying "busy" instead of its name once its first request had finished. Every button now always tells the screen reader its name and whether it is busy, so it is announced by its name again when loading ends.
- **Keyboard covered the field being typed in on Android (`QM-92`)**: on sign-in, reset password, profile, delete account and the desk's walk-in form, the keyboard hid the focused field. Every screen now makes room for the keyboard, so the field being typed in stays visible.
- **Invisible status bar on Android (`QM-93`)**: with the phone in dark mode, the clock, battery and signal icons were white on the app's white header. The app has one light theme, so it now always uses the light appearance with dark status-bar icons.
- **Leave-queue confirmation opened off screen on phones (`QM-97`)**: tapping Leave queue opened the confirmation below the fold, hiding Stay in the queue. The screen now scrolls just far enough to show the whole confirmation.
- **Failed leave message could be off screen on phones (`QM-111`)**: when leaving the queue failed, the message appeared at the top of the screen while the visitor was looking at the confirmation further down. It now appears inside the confirmation, which scrolls so the message and both buttons are visible.
- **Sign-up error appeared out of view (`QM-96`)**: signing up with an email that already has an account showed the message at the top of the form while the visitor was at the button, so the tap seemed to do nothing. On sign-up, sign-in and set-new-password, a message that belongs to no field now appears right above the button and scrolls into view after every failed try. A field's error still shows under the field, and the first field with an error scrolls into view.
- **Two banners for one outage (`QM-98`)**: with no connection, the queue screens showed both "Reconnecting…" and "No connection". While the screen already says loading failed, the reconnecting banner now stays hidden, so one outage shows one message.
- **Desk Undo appeared off screen for lower rows (`QM-95`)**: after Start, Complete or No-show on a row further down a long queue, the 10-second Undo bar appeared above the list, out of view, so the undo window passed unseen. The bar now appears in the list where the action was taken: right below the row, or in its place once the row leaves the list. If it is still out of view it scrolls in once; live refreshes don't pull the screen back.
- **Long names broke mid-word on the desk (`QM-99`)**: on a phone, a long patient name was squeezed between the token and the status pill and split inside words, and the Missed today button squeezed its row the same way. The status pill now sits under the name, beside the visit details, and the Missed today button sits below the name, so the name has the full row width and wraps between words (only a single word wider than the row still breaks). The same fix applies to the visitor's clinic list and Recent visits, where the Join queue button or status pill moves below a long clinic name on a phone, and to the Clinic tab, where Edit moves below a long clinic name or address. The Up next board still shows one line and ends a long name with "…"; the row below it shows the full name.

### Security
- **Easily guessed passwords were accepted (`QM-100`)**: sign-up and password reset refused only passwords shorter than 8 characters, so `12345678` was accepted. A new password is now also refused, with the reason shown, when it is one repeated character, a straight run such as `12345678`, `abcdefgh` or `qwertyui`, or one of the most used passwords. The API also refuses passwords found in known data breaches (`400 PASSWORD_BREACHED`), checked against Have I Been Pwned without sending the password: only the first 5 characters of its SHA-1 hash leave the server. If that service is unavailable, sign-up still works.
- **Unaccepted operator invites held the address (`QM-104`)**: an operator invite creates the account at once, so an ignored invite kept the address taken and its owner could not sign up until the inviting clinic removed it. Now:
  - An invite not accepted within 72 hours of the last invite, and with no set-password link still working, is cancelled: the clinic's list drops it, another clinic may invite the address, the address can sign up, and the account and the invite's email are deleted after a later request.
  - Signing up with an address whose only account is a lapsed invite works and cancels the invite. While the invite is live, sign-up still says the email is taken, since sign-up does not verify the email. An account whose holder set a password is never touched.
  - The limit of 5 invites an hour to one address counts per clinic, so one clinic can't use up another's; all clinics together may send at most 20 an hour to one address. Only invites that email a link count, so refused attempts can't use up a clinic's invites.
  - Forgot-password no longer issues a link for an invite nobody has accepted (same generic answer), so nobody can keep an invite alive that way. The invitee asks the clinic to invite them again.
  - Every refused invite (wrong role, another clinic's operator, not the caller's location, rate limits) is written to the audit log with who tried, the clinic, the location and the reason. The address is stored only as a keyed hash, erased after 90 days or when that address's account is deleted. A failed audit write never changes the answer, and one owner gets at most 100 such rows an hour.

## [0.7.0] - 2026-12-09

### Added
- **Error-tracking check (`QM-66`)**: `POST /api/v1/health/error-test` throws on purpose so a deploy can prove errors reach Sentry. It is off unless `SENTRY_TEST_TOKEN` is set and the caller sends the same value.
- **Clinic tab and Close day (`QM-67`)**:
  - Providers get a Clinic tab to add and edit locations and switch a queue on or off, so a new owner can open a queue without leaving the app.
  - The desk and the provider can close the day: tickets still waiting are expired and no one new can join until the next day, when the queue opens again by itself. Reopen undoes a close at any time.
  - Providers invite operators by email from each location. The invitee sets their own password from a link that works once and expires in 72 hours; there is no shared temporary password. The list shows whose invite is still waiting, and a new link can be sent.
  - Removing an operator asks first, signs them out everywhere and ends their access at once, including a queue screen they already have open. Inviting them again restores it.
- **Clinic search and paging (`QM-86`)**:
  - Visitors can search clinics by name or by a word in the address, and load more with "Show more clinics", so every listed clinic can be found and joined (before, only the 20 newest were shown).
  - `GET /api/v1/locations` takes `q` and `cursor`, returns `hasMore` and `nextCursor`, lists by name, and applies the open filter before the page limit so pages are full. It is limited to 600 requests a minute per IP address.
- **Nightly off-site database backups (`QM-79`)**: every night at 02:00 IST a workflow dumps the production database with the `pg_dump` of the server's own major version, encrypts it with `age` (v1.4.0, pinned) to a post-quantum key kept offline, and uploads it to a Backblaze B2 bucket, where Object Lock keeps each copy for 30 days and a lifecycle rule removes it after 31. Each upload is read back and checked. A failed run emails the owner and an optional heartbeat catches a run that never started. `.github/scripts/db-restore-drill.sh` restores the newest backup into a throwaway container for the monthly restore drill.
- **Desk keyboard shortcuts and a new-arrival chime (`QM-73`)**:
  - On the web, the desk takes single keys: `N` call next, `S` start, `C` complete, `X` no-show, `U` undo, `W` walk-in Name field, `R` refresh, `M` mute the chime and `?` for the list. Keys are ignored while typing in a field and with Ctrl, Cmd or Alt held. Remove has no key and still asks first.
  - "Keyboard shortcuts (?)" in the Live queue header opens the list, which has a switch to turn shortcuts off; the choice is remembered in the browser.
  - The desk plays a short chime and announces "New visitor: token N" when a visitor joins. It stays quiet on the first load, after switching location, on a catch-up re-read and for the desk's own walk-ins. Muting is remembered in the browser.
- **Readable stack traces in Sentry (`QM-105`)**: the API's image build uploads its source maps to Sentry, so an error shows the TypeScript file, line and code instead of a minified bundle. The upload needs a Sentry organization token in a Render secret file named `SENTRY_AUTH_TOKEN`; a build without it only skips the upload.

### Changed
- The API image no longer contains source map files, and with tracing off the Sentry SDK no longer hooks module loading. Sentry events name stack frames relative to the build output and carry a `turbopack` tag and the installed package list (`QM-105`).
- `POST /api/v1/auth/invite-operator` no longer takes `temporaryPassword` and returns `{ operator, locationId, outcome }` (`QM-67`).
- `GET /api/v1/queue/live` also returns `serverTime`, the server's time when the read began. The desk's new-arrival chime uses it to tell a visitor who just joined from an entry that was already there (`QM-73`).
- **Requests time out, and turn alerts no longer slow the desk (`QM-70`)**:
  - The app's requests had no time limit, so the first one after the server had idled was a silent spinner. Reads now wait up to 20 seconds and are retried twice; writes wait up to 45 seconds and are sent once. While any request has waited more than 4 seconds, every screen shows "Waking up the server".
  - Join, walk-in, call next, status changes and cancel used to wait while SMS, WhatsApp and push alerts were sent one after another. Alerts are now sent after the response, all at once, and a failed send is reported to Sentry.
- **Production deploys only on version tags (`QM-87`, `QM-101`)**: a merge to `main` deploys the development environment only. Pushing a `vX.Y.Z` tag on `main` releases that commit to production once it is confirmed on `main` and already healthy on dev. Both web builds serve `/version.json` so a deploy can be confirmed by commit.

### Fixed
- **Sign-up errors and email probing (`QM-76`)**:
  - The sign-up screen said "That email may already be registered" for every failure, including server errors and rejected fields. It now shows the real reason. A proxy's error page is no longer reported as "No connection".
  - Sign-up says when an email already has an account, so it could be used to test which emails are registered. One IP now gets at most 20 of those answers an hour, then `429` for every sign-up. The limit is high so visitors sharing a mobile carrier's IP aren't blocked. The "too many attempts" message points to sign-in and password reset.
- **First live update after opening the queue arrived late (`QM-107`)**: in a browser, the first change the desk made after a visitor or operator opened the queue could take up to about 15 seconds to show; later ones were instant. On the HTTP/3 path through the proxy in front of the API, the first small pieces of the live stream were held back. The stream now opens with 8 KB of padding; on dev the first update then arrived in under a second.
- **Insights numbers (`QM-69`)**:
  - Average wait is now the time from joining to being called; the time with the provider is shown separately as the average visit. Before, "average wait" included the visit.
  - The no-show rate is no-shows out of the people served or marked no-show, not out of every token.
  - "Last 7 days" and "Last 30 days" are whole clinic days (4 am to 4 am, location time) including today, not a rolling window of hours.
  - Every token in the period is counted; busy periods are no longer cut off at 5000.
  - Every figure's label says what it counts, and tokens not served before the day ended and tokens still in the queue are shown, so the figures add up to the tokens issued.
- **Live updates on the visitor's tickets (`QM-90`, `QM-91`)**:
  - With tickets at two clinics, every ticket now updates when its desk acts. Before, only the newest ticket did: the other could stay on "Waiting" after being called, or on "It's your turn" after the visit ended.
  - A visitor who was marked as missed, cancelled or completed sees the ticket return when the desk brings them back. Before, the phone stayed on the notice and joining again was refused.
  - Tickets are re-read when the app returns to the foreground, and at least once a minute while the app is open, so one missed update can no longer leave a ticket out of date. After a lost connection the app retries every few seconds instead of waiting up to a minute: a browser catches up the moment the network is back, the Android app within about 15 seconds (up to 45 if the connection died without an error).
  - Listening to more clinics does not re-read the public clinic list more often: only an update at a clinic where the visitor is waiting does.
  - `GET /api/v1/queue/stream` accepts `locationId` up to 10 times for a visitor, so one connection covers all their clinics. Staff streams still take one.
- **A release tag could deploy a commit that had not passed CI (`QM-110`)**: the Release workflow's tests ran beside the production deploy, not before it. The release now waits until the tagged commit has passed CI, on its push to `main` or in the Release workflow, and stops before touching the database if it hasn't.
- **Production only runs released code (`QM-106`)**:
  - On 2026-12-07, saving an environment variable in the Render dashboard rebuilt the production API from the head of `main`, ahead of the release and of the database's migrations. Requests that read a location or a user failed for about nine minutes, and no monitor alerted.
  - The production API and web app now build a `production` branch instead of `main`. Only a version-tag release moves that branch, to the tagged commit, after the database is migrated. A rebuild started from the dashboard gets the last release.
  - `GET /api/v1/health/ready` returns 503 with `"schema": "behind"` when the database has not had every migration the running build was shipped with, and reports `"schema": "current"` when it has. A database that is ahead of the code still counts as ready.
  - A production release now waits for `/health/ready` before it deploys the web app, and needs a new secret, `PRODUCTION_BRANCH_DEPLOY_KEY`, kept in a `production` GitHub environment that only version tags can use. The two jobs that read it run no dependency code.
  - The deployment guide says how to change a production environment variable without shipping other code, and what each dashboard button deploys.

### Security
- **Content-Security-Policy and HSTS on the web app (`QM-78`)**: the web app only loads its own scripts, fonts and images and only talks to its own API. Inline scripts and `eval` are blocked. Browsers are told to use HTTPS only.

## [0.6.0] - 2026-12-07

### Added
- **Your turn and visit outcomes (`QM-63`)**:
  - Visitors get a clear "It's your turn" screen when called.
  - Every visit ends with an explanation: served, marked as missed, cancelled, or the day closed before their turn.
  - Recent visits are listed. Screen readers announce being called and the outcome.
- **Desk undo (`QM-64`)**:
  - Undo for 10 seconds after Start, Complete (a visit can be reopened for up to 10 minutes) and No-show.
  - Removing a token asks for confirmation first.
  - "Missed today" brings a no-show back to their original token within 30 minutes, or adds them to the end of the line after that.
  - Stale or conflicting changes are refused, no visitor ever holds two live tickets, and every reversal is audited.
- **Readiness check and error tracking (`QM-66`)**:
  - `GET /api/v1/health/ready` checks the database and returns 503 when it's unreachable.
  - Sentry reports unhandled API errors when `SENTRY_DSN` is set, with patient data scrubbed.
  - Database connections time out after 10 seconds.

### Fixed
- **Sessions last the clinic day (`QM-60`, `QM-82`)**:
  - Access tokens refresh automatically, and sessions persist across reloads: SecureStore on Android, the browser tab on web.
  - Signing out revokes the refresh token on the server.
- **Safe deploys (`QM-61`)**: every API deploy migrates the database first, then deploys that exact commit and waits until it's live.
- **Day close (`QM-62`)**: tickets left active from an earlier queue day (which runs 04:00 to 04:00) become `EXPIRED`, so they stop showing as live. `EXPIRED` was added in its own release first, so a rollback stays safe.
- **Walk-ins (`QM-65`)**:
  - Retrying an intake returns the same token.
  - The phone is optional unless alerts are on.
  - A phone already used today raises a warning, with an override for a shared family phone.
  - The issued token is shown prominently.

## [0.5.0] - 2026-12-05

### Added
- **Account deletion (`QM-50`)**: visitors and front-desk staff can delete their account from the Profile tab after re-entering their password. In one transaction it cancels active tickets, removes name, phone, notes, age and gender from past visits (clinic totals stay anonymous), clears alert-log details, deletes the account and its sign-ins, and writes an audit record with no personal data. Clinic owners delete by email, so their clinic isn't orphaned. The public `/delete-account` page is the account-deletion link that Google Play requires.
- **Privacy policy (`QM-46`)**: a public `/privacy` page, linked from sign-in and registration, for Q Private Limited. It describes only what the app actually does.
- **Password reset email (`QM-56`)**: forgot-password now emails a one-time link (15 minutes) through Resend from `no-reply@mail.shubham-yadav.in`, and a new `/reset-password` screen sets the new password. A successful reset retires every other outstanding link. The email holds no user-supplied text, and the response time doesn't reveal whether an account exists.

### Fixed
- **Alert consent (`QM-57`)**: online joins no longer send SMS or WhatsApp without asking. Visitors turn on "Text me when my turn is near", which is off by default, and their ticket shows whether alerts are on. A migration turned alerts off for tickets that were still active and had been opted in without asking. The walk-in switch now names both SMS and WhatsApp.
- **Forgot-password copy (`QM-56`)**: the screen says a link was sent only when the request succeeded.

### Changed
- **TypeScript 6 (`QM-47`)**: `typescript ~6.0.3` everywhere, so `expo doctor` passes all 20 checks. `@qm/shared` uses `Node16` resolution and still outputs CommonJS. Live-sync streaming is now detected at runtime.

## [0.4.0] - 2026-12-05

### Added
- **Q Clock design system and redesign (`QM-51`)**: every screen now uses one visual system.
  - **Foundation (`QM-52`)**: Big Shoulders Display for numbers and Instrument Sans for the UI, colour tokens with WCAG contrast tests (text 4.5:1, controls 3:1), shared primitives (`Screen`, `Button`, `TextField`, `StatusPill`, `Numeral`) and the app header. Teal is reserved for live states.
  - **Visitor screens (`QM-53`)**: welcome, sign-in, registration and password reset; the queue shows your token inside a ring that fills as the line moves (it honours reduced motion, and screen readers hear the same information); the Profile tab.
  - **Staff screens (`QM-54`)**: the desk has a "Now serving" board, live queue rows with per-token actions and walk-in intake, in two columns on wide screens. Insights shows online vs walk-in share.
- **Profile tab (`QM-31`)**: account details and self-service phone number updates.
- **Brand (`QM-35`)**: the Q Clock icon set, splash screen, web favicon and store artwork.
- **Google Play listing (`QM-46`)**: listing copy, data safety and content rating answers, screenshots, and an EAS Submit profile.

### Changed
- **Phone numbers (`QM-33`)**: validated as E.164; Indian mobile numbers get +91 added automatically.

### Fixed
- **Security (`QM-34`)**: rate limits read the client IP only from the trusted proxy header, so a spoofed `X-Forwarded-For` can no longer bypass them. Sign-in also has per-account limits, with failure slots reserved atomically so a burst of concurrent attempts can't get past them. The profile update limit is keyed on the user (`QM-31`).
- **Live queue (`QM-32`)**: it shows loading or an error, never "empty", before the first load finishes.
- **Android builds (`QM-37`)**: EAS builds `@qm/shared` before Metro bundles the app; `expo-system-ui` is installed so Android applies the light or dark setting (`QM-44`).
- **Sign-in flow (`QM-48`, `QM-49`)**: a single Home screen after sign-in or registration, with its title no longer cut off on short screens.
- **Deploys (`QM-24`, `QM-25`)**: the Render deploy hook secret is trimmed before use, and React is deduplicated to a single 19.3.0 copy across workspaces.

## [0.3.0] - 2026-12-04

### Added
- **Web App (`QM-26`, [ADR-002](docs/02-architecture/ADR-002-Web-Client-Expo-Web.md))**: Queue Manager runs in the browser at https://queue-manager-web-q4co.onrender.com. iPhone users use the web app; there's no App Store build.
  - **Expo for Web build (`QM-27`)**: `npm run build:web -w @qm/mobile`, also run in CI. Content is capped at 720px and forms at 420px; every input is labelled; Enter submits each form, with a double-submit guard; radio and tab ARIA states are set; each page sets its own title; the live-sync Reconnecting banner appears only on web, never on native.
  - **API CORS allowlist (`QM-28`)**: the Next.js 16 `proxy.ts` reads `CORS_ALLOWED_ORIGINS`. It never accepts `*` or `null`, sends no credentials, and leaves native and curl requests untouched.
  - **Render Static Site (`QM-29`)**: `queue-manager-web` in `render.yaml` has an SPA rewrite and security headers (`nosniff`, `Referrer-Policy`, `frame-ancestors 'none'`, `X-Frame-Options`) plus long-lived caching for bundles. A web smoke-test section was added.

### Fixed
- **Login 500 on Render (`QM-24`)**: access tokens are now signed with `JWT_SECRET`, matching the deploy configs (`JWT_ACCESS_SECRET` was read before).
- **Self-registered users couldn't join a queue (`QM-30`)**: a phone number is now required at `USER` registration and collected on the register form.

### Changed
- **Production (`QM-24`, `QM-25`)**: Render now runs in Singapore, next to Neon. The migrate workflow requires `SEED_DEMO_PASSWORD` before seeding production. EAS builds point at the live API URL.
- **Dependencies**: `react` 19.3.0 to match Expo SDK 58 and `react-dom`.

## [0.2.0] - 2026-12-04

### Added
- **Containerization (`QM-21`)**: Multi-stage `node:26-alpine` Dockerfiles for `apps/api` and `apps/mobile`, `docker-compose.yml` (`postgres:17-alpine`, `migrate`, `api`, `mobile`), `.dockerignore`, and `.env.example`.
- **Release Pipeline (`QM-23`)**: Automated `.github/workflows/release.yml` to build & push `ghcr.io/queue-privated-limited/queue-manager-api` and attach `docker-compose.prod.yml`, `.env.example`, image digest, and `SHA256SUMS.txt` on `v*` tags.
- **Free-Tier Production Deployment (`QM-24`)**: Added `render.yaml` Blueprint (Render Free Tier), `.github/workflows/deploy-migrate.yml` (Neon PostgreSQL migrations + Render deploy hook), and `docs/03-devops/Production-Deployment.md`.
- **Mobile EAS Builds (`QM-25`)**: Added `apps/mobile/eas.json` (`development`, `preview` `.apk`, `production` `.aab`), `.easignore`, `app.json` bundle/package IDs, `.github/workflows/mobile-eas.yml`, and `docs/03-devops/Mobile-EAS-Releases.md`.

## [0.1.0] - 2026-12-04

### Added
- **Foundation & Monorepo (`QM-6`, `QM-7`, `QM-8`)**:
  - OPC Agentic Development Lifecycle (`.agents/skills/`), Docs-as-Code (`docs/`), and GitHub Actions CI (`verify`, `pr-check`, `CodeQL`).
  - TypeScript workspaces (`packages/shared`, `apps/api` Next.js App Router, `apps/mobile` Expo React Native) with PostgreSQL + Prisma 7 schema and migrations.
- **Auth, Onboarding & Location CRUD (`QM-9`, `QM-10`)**:
  - Role-based JWT access + rotating refresh tokens, password reset, and server-side RBAC (`USER`, `OPERATOR`, `SERVICE_PROVIDER`).
  - `SERVICE_PROVIDER` onboarding, `ServiceLocation` CRUD, and `OPERATOR` invite flow.
- **Core Queue Engine (`QM-11`, `QM-12`, `QM-13`)**:
  - Timezone-safe `queueDate` calculation and `SELECT ... FOR UPDATE` transactional token allocation.
  - `USER` queue join (with `idempotencyKey`), live position view, and cancellation (`QueueUserView`).
  - `OPERATOR` fast walk-in intake (`<20s`: `name`, `gender`, `age`, `phoneNumber`, `smsConsent`) and live queue list (`OperatorQueueView`).
  - `SERVICE_PROVIDER` desk actions (`call-next`, `IN_PROGRESS` / `COMPLETED` with notes / `NO_SHOW`) and operator-absent fallback.
- **Real-Time, Notifications & Insights (`QM-14`, `QM-15`, `QM-16`)**:
  - Per-location SSE stream (`GET /api/v1/queue/stream`) + mobile `useQueueLiveSync` hook with bounded polling fallback.
  - Turn-approaching Push, SMS, and WhatsApp notification dispatcher with `smsConsent` enforcement, `NotificationLog`, and `GET /api/v1/queue/[id]/notifications`.
  - `SERVICE_PROVIDER` `Insights` API (`GET /api/v1/insights`) and mobile `InsightsView` tab.
- **QA, Seed & Release (`QM-17`)**:
  - Multi-role E2E journey test suite (`apps/api/src/app/api/v1/e2e-flow.test.ts`).
  - Idempotent demo seed data (`apps/api/prisma/seed.ts`) and staging smoke-test checklist (`docs/05-qa/Staging-Smoke-Test-v0.1.0.md`).
