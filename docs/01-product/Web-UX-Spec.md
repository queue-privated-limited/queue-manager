# Web UX Spec: Queue Manager in the Browser (`QM-26`, `QM-27`)

> The web client is the same Expo Router app as mobile ([ADR-002](../02-architecture/ADR-002-Web-Client-Expo-Web.md)). This spec covers **only what differs on web**. Flows, roles and screen content follow [Personas-and-Journeys.md](Personas-and-Journeys.md).

## 1. Flow

```mermaid
flowchart TD
  A[Open web URL] --> B{Session in memory?}
  B -- No / page refreshed --> L[Login]
  L -->|valid| R{Role}
  L -->|invalid| LE[Inline error, focus on first invalid field]
  B -- Yes --> R
  R -- USER --> U[Queue: pick location, join, live position]
  R -- OPERATOR --> O[Queue: walk-in intake + live list]
  R -- SERVICE_PROVIDER --> P[Queue desk + Clinic + Insights]
  U & O & P --> X{Live sync}
  X -- stream ok --> X
  X -- stream drops --> S[Reconnecting banner, polling fallback]
  S --> X
  DL[Deep link e.g. /register] --> B
```

## 2. Layout

The layout is mobile-first and stays usable from 360px up to wide desktop screens.

```text
≥ 1024px                                    360–767px
┌──────────────────────────────────────┐    ┌──────────────┐
│  Queue Manager        [Role] [Logout]│    │ QM   [≡]     │
│  ┌──────────── max 720px ─────────┐  │    │──────────────│
│  │  Queue | Insights | Profile    │  │    │  content     │
│  │                                │  │    │  (full width,│
│  │  content (single column)       │  │    │  16px gutter)│
│  │                                │  │    │              │
│  └────────────────────────────────┘  │    │ [tab bar]    │
└──────────────────────────────────────┘    └──────────────┘
```

- **Content width:** capped at **720px** and centered on wide screens. Forms are capped at **420px**.
- **No horizontal scrolling** at 360, 768 or 1280px.
- **Role tabs:** `USER`/`OPERATOR` see Queue and Profile; `SERVICE_PROVIDER` sees Queue, Clinic, Insights and Profile (`QM-67`).

## 3. States (every screen)

| State | Web behavior |
| :--- | :--- |
| Default | As on mobile |
| Loading | Skeleton rows; submit buttons disabled with "Saving…" to prevent double submits |
| Empty | Message plus a primary action, e.g. "No one in queue — Add walk-in" |
| Error | Inline banner with a retry; field errors sit next to their inputs |
| Live / stale | A "Reconnecting…" banner appears while on polling fallback and clears when the stream resumes. A visitor's every ticket, at every clinic, follows its desk within a few seconds, and so does a ticket the desk brings back after a missed, cancelled or completed notice (`QM-90`, `QM-91`). Tickets are re-read on returning to the tab or the app. When the network comes back a browser catches up at once; the native app has no such signal and catches up at its next retry, within about 15 seconds (up to 45 if the connection died without an error) |

## 4. Accessibility & Keyboard

- **Keyboard:** every action is reachable with Tab, and the focus order follows the visual order.
- **Focus ring:** always visible, never removed with `outline: none` alone.
- **Forms:** Enter submits the form; Esc closes dialogs.
- **Semantic roles:** use `accessibilityRole` (renders as semantic HTML via react-native-web), labels on all inputs, and headings for each screen title.
- **Live updates:** queue position changes are announced with `aria-live="polite"`, via `accessibilityLiveRegion` on web.
- **Sizing:** targets are at least 44×44px; colour contrast meets WCAG AA. No text is smaller than 14px, status pills, field hints and errors included, and at 200% text size (browser zoom on the web, the Android font setting on the phone) the ticket card and its pill wrap instead of being cut off or overlapping (`QM-77`).
- **Ticket controls name their clinic (`QM-77`):** a visitor can hold several tickets, so each ticket card's buttons are named for the clinic and token while showing the short text: "Leave queue at Apollo Andheri, token 12" (both the first Leave queue and the one in the confirmation) and "Stay in the queue at Apollo Andheri, token 12". A ticket without a clinic name reads "Leave queue, token 12". The "Text me when my turn is near" switch applies to the next queue joined: it is named for that clinic when it is the only one that can be joined, with none left to load ("Text me when my turn is near, at Aarey Hospital, by SMS"), and otherwise "Text me when my turn is near, for the next clinic I join, by SMS". The last words name the one channel alerts use, from `alerts.channel` on `GET /auth/me` ("by WhatsApp" when it says `WHATSAPP`, "by text message" when the API doesn't say; `QM-222`). Each name starts with the visible text, so voice control finds the button by what it shows.
- **Alerts switches only when SMS can be sent (`QM-212`):** the visitor's "Text me when my turn is near" switch and the desk's walk-in alerts switch show only when `GET /auth/me` says they can be used: `alerts.sms` for the visitor's, `alerts.walkIn` for the desk's (`QM-215`: walk-ins also need the desk code). While the API has no SMS provider configured, or its profile can't be read, neither switch is shown and nothing else moves: the controls around them keep their order for keyboard and screen reader users, and the visitor's ticket says "Turn alerts are off for this visit".
- **Desk code for walk-in alerts (`QM-215`):** a walk-in who agrees to alerts gets none until they confirm their phone at the desk. The form's switch needs an Indian mobile number. Once the token is issued, its card shows a panel, "Agreed to turn alerts. Confirm their phone with a code to start them. Tell them they can ask the desk to stop alerts at any time.", with **Send code**; any other waiting walk-in that agreed and isn't confirmed shows the same panel in its queue row, above the row's buttons, and never in both places. Skipping it is fine: staff call that visitor by token number. States:
  - *Default:* Send code (named "Send code for alerts, token 12").
  - *Sent:* "We've sent a 6-digit code to the visitor's phone if it can receive one. Ask them to read it out.", the field "Code for token 12", **Confirm code**, and **Resend code in 60 s** counting down. The panel shows neither the number nor whether a code went out.
  - *Loading:* "Sending..." or "Checking..." on the button pressed; one request at a time per ticket.
  - *Error:* beside the code field, or above Send code: a wrong or expired code, no connection, or a limit with its wait ("Try again in 40 seconds."). A ticket out of codes (3) says to enter the last one or call the visitor by token number. When the API says a code was already sent (at another desk, or before a reload), the code field shows, so it can be entered. If the ticket changed elsewhere, the panel goes and the desk's error line says why.
  - *Confirmed:* the panel goes, the row reads "Walk-in, alerts on", and screen readers hear "Phone confirmed for token 12. They'll get turn alerts."
  - *Focus:* after Send code, the code field; on Android also after Resend code pressed with a keyboard or switch access, since Resend is then unavailable for 60 s (`QM-235`); on the web after Confirm code, the Name field (from the card) or the row's Start. Never away from a field being typed in.
  The panel is one native view, so keyboard and screen reader order stays row by row (QM-201). When the switch is hidden, the form keeps the order Name, Phone number, Age, Gender, Issue token.
- **Turning a walk-in's alerts off (`QM-227`):** a walk-in has no ticket on their phone, so they ask the desk. Every active row whose visitor agreed to alerts, confirmed or not, ends its buttons with **Turn off alerts** ("Turn off alerts for token 12"), also when alerts can't be turned on any more. States:
  - *Asking:* a box under the buttons, as for Remove (one of the two at a time), since it can't be undone: "Turn off alerts for token 12? They can't be turned on again for this visit. Call them by token number.", with **Turn off alerts** and **Keep**. Esc keeps.
  - *Loading:* "Turning off..."; Keep waits.
  - *Error:* in the box, read out, and the box stays open to try again. If the ticket is gone, the box closes and the desk's error line says so.
  - *Done:* the box, the button, "alerts on" and any code panel go, and screen readers hear "Turn alerts are off for token 12." Other desks follow by live sync.
  - *Focus:* after it is done, the row's Start or Complete; after an error, back to the box's Turn off alerts; after Keep, the row's Turn off alerts. On the web never away from a field being typed in; on Android only while a keyboard is in use and the screen isn't touched meanwhile (QM-210).
- **Alerts on the ticket (`QM-75`):** while `alerts.sms` is true, and also whenever the ticket holds consent (so it can always be withdrawn), each waiting ticket card has its own "Text me when my turn is near" switch, after the alerts note and before the browser-alerts control and Leave queue, so the card's focus order stays ring, place, status, note, switch, browser alerts, Leave queue (`QM-201`). It is a `SwitchRow` (`QM-208`), so its focus ring follows `QM-206`, on the card's light paper tone. It is named for the ticket's clinic and token, starting with the visible text: "Text me when my turn is near at Apollo Andheri, token 12, by SMS", with the note under it ("By SMS to the phone number on your profile, for this visit") read as its hint; both name the channel as the join switch does (`QM-222`). It shows the ticket's stored consent; a change shows at once, and if it is refused or the connection drops, the switch goes back and the reason shows just below it as an alert. When turning alerts on is refused because the phone isn't verified (`PHONE_NOT_VERIFIED`, `QM-223`), a "Go to Profile" button follows the reason, as after a refused join. While one ticket's change is on its way, the other tickets' switches are disabled until it settles; a refusal saying SMS isn't configured also hides the way to turn alerts on. The card that says "It's your turn" has no switch.
- **Page titles:** each route sets `document.title`, e.g. "Login · Queue Manager".

### Desk keyboard shortcuts and new-arrival chime (`QM-73`)

On the web, the staff desk takes single-key shortcuts. A key does what its button does, and nothing when that button is missing or busy; `N`, `S`, `C`, `X` and `U` do nothing while one of the desk's own requests is in flight, so a double press never calls twice.

| Key | Action |
| :--- | :--- |
| `N` | Call next |
| `S` | Start the lowest waiting token |
| `C` | Complete the token being served (the one on the board) |
| `X` | Mark the token on the board as no-show; Undo is offered as for the button |
| `U` | Undo the last action while its Undo bar is showing |
| `W` | Move focus to the walk-in Name field |
| `R` | Refresh the queue |
| `M` | Turn the new-arrival chime off or on |
| `?` | Show or hide the shortcut list |
| `Esc` | Close the shortcut list, or cancel a pending Remove |

- **When keys are ignored:** while focus is in a text field, text area, select or editable element (Esc still works there), with Ctrl, Cmd or Alt held, and on a held-down key. Remove has no key, so it always asks first. `/`, `'`, F6, Space and Enter are left to the browser and screen readers.
- **Shortcut list:** "Keyboard shortcuts (?)" in the Live queue header opens the same list as `?`. It is a dialog; focus moves to Close and returns to the button when it closes.
- **Turning shortcuts off (WCAG 2.1.4):** the list has a "Keyboard shortcuts on" switch, remembered in the browser. While off, only Esc works.
- **Esc in a field:** closes the list but leaves focus in the field.
- **Focus follows Undo (`QM-210`):** on the web and on Android, after a desk action that offers Undo (Start, Complete, No-show, by button or key), keyboard focus moves to the Undo button, so it is one key away during its 10 seconds. On Android this happens only when a keyboard or switch access is in use (a tap moves no focus, and a touch hides the focus ring in the queue until a key is used). On both, it doesn't happen while the operator is typing in a field. When the offer is used or runs out while Undo has focus, focus goes to the token's row (its Start or Complete), or to the row now in its place, or to the row above if it was last, or to Refresh if the list is empty. An undo's bar stays, with its spinner, until the token's row is back. On Android, whenever a row's control goes while it has keyboard focus (after Remove, Keep, Bring back, a refusal or another desk's change), focus goes to that same row, neighbour or Refresh instead of the top of the page. An action that fails leaves focus on its button there.
- **A late key doesn't press what focus was just moved to, except Undo (`QM-210`):** when the desk moves focus as another control goes (an offer that ran out, a removed row, Keep), an Enter or Space meant for that control could land on the next one, such as the neighbour's Start. So a button given focus this way refuses keys for 1 second, on the web and on Android, and screen readers hear "Focus just moved to Start token 3. Press again to use it." The next press works. Touches and clicks are never refused. Undo takes a key at once, since its offer is short. On the web, a held Enter or Space presses a button once, however long it is held and wherever focus moves.
- **Working buttons keep focus on Android (`QM-210`):** a button whose request is running shows its spinner, or dims with the rest of its row, and ignores presses, but isn't disabled there: Android moves focus off a disabled control to the first one on the page. TalkBack says "busy" without "disabled" for it. The Accepting patients switches do the same while a change to one is saved (`QM-235`). A button that is unavailable, such as Resend during its countdown, is still disabled, so TalkBack says "disabled" and the wait in its name. The web and iOS are unchanged.
- **The desk's Try again hands focus to Refresh on Android (`QM-235`):** when the queue or the desk's locations load after a failure, Try again goes. If it had keyboard focus, focus moves to the Live queue's Refresh, which does the same thing, and which refuses a late key for 1 second as above. If the load fails again, focus stays on Try again. On every platform, while the desk's locations reload, the message is "Loading the desk...", and the button stays Try again and ignores further presses.
- **Screen readers:** each keyed action is announced politely, e.g. "Calling the next token.", "No one is waiting.", "Nothing to undo."; Start, Complete and No-show are announced with their Undo offer.
- **New-arrival chime:** a short two-note tone (Web Audio, no sound file) and a polite announcement "New visitor: token N" when a visitor joins this desk's location. It plays for an entry that is waiting (Waiting, or already Notified: a visitor who joins near the front is notified at once) and that this desk had not seen at this location, in the queue or under "Missed today", once a live update from the server says the queue changed. If the desk reloads the queue itself (an action, Refresh) before that update's re-read lands, the desk's reload still chimes for the visitor. It does not play on the first load, after switching location, on a catch-up re-read (reconnecting, returning to the tab, the periodic check), for a visitor brought back from "Missed today", for an entry created before the desk's first read at the location (`serverTime` from `GET /queue/live`, so the device clock plays no part), or for the desk's own walk-ins, and it stays quiet while the desk's own walk-in is in flight and for 2 seconds after (the stream's update can arrive before the desk knows the new entry). A live update that was merged with a catch-up re-read counts as a catch-up.
- **Sound needs a click first:** browsers allow audio only after a click or key press on the page; until then the chime is silent and the announcement still happens.
- **Muting:** `M` or the "Chime when a visitor joins" switch in the shortcut list. The choice is remembered in the browser (`localStorage`); if storage is blocked, the chime starts on and a mute lasts for the page view.
- **Native app:** no shortcuts and no chime; the announcement is made there too.

## 5. Web-Specific Notes

- **Sessions (ADR-003, `QM-60`):** a browser reload keeps the user signed in (refresh token in the tab's `sessionStorage`), while closing the tab ends the session. Sessions refresh automatically before the 15-minute access token runs out. If the session can't be renewed, the welcome screen says "Your session ended. Sign in again to continue."
- **No push on web:** turn alerts arrive by text message (one SMS per alert at launch, `QM-213`), and the queue screen says so.

### Being called (`QM-68`)

When the desk calls the visitor's ticket (call-next, or Start on their row), the open app signals it once, as soon as the live update's re-read shows the ticket `IN_PROGRESS`:

- **Screen:** the ticket turns into "It's your turn", token N, "Go to the counter now." (`QM-63`), and screen readers hear it assertively.
- **Phone app:** the phone vibrates (buzz, pause, buzz; iOS gives one buzz).
- **Browser tab:** the title becomes "Your turn: token N · Queue Manager" for as long as the ticket is being called, so a visitor in another tab sees it in the tab strip. It returns to the screen's title when the visit ends, the call is undone or the visitor switches tab in the app. Android Chrome also vibrates if the page has had a tap.
- **Browser notification:** "It's your turn", "Token N at Clinic. Go to the counter now.", only if the visitor allowed notifications for the site.

**Asking for notification permission (UX decision).** Never on page load. Under a waiting ticket, on a desktop browser that hasn't been asked yet, a line reads "Get a notification from this browser when you're called, even in another tab." with a secondary button **Notify me when I'm called**. Only that tap shows the browser's permission prompt; while it is open the button reads "Waiting for your browser...". After the answer the button is gone and the line says what happens instead:

| Browser state | Line under the waiting ticket |
| :--- | :--- |
| Not asked yet | "Get a notification from this browser when you're called, even in another tab." + button |
| Allowed | "This browser will notify you when you're called." |
| Blocked | "Notifications are blocked for this site in your browser's settings. Keep this tab open: its title changes when you're called." |
| Phone browser, or no notification support | "Keep this tab open: its title changes when you're called." |

Phone browsers aren't offered notifications: Android Chrome shows a page's notifications only through a service worker, which the web app doesn't have, and iOS Safari only for a site added to the home screen. There the screen, the title and (Android) vibration carry the signal. The phone app shows no such line; it vibrates.

**Once per call.** Each call has its own time (`calledAt` on `/queue/my`), and the calls already signalled are remembered on the device (`localStorage` in the browser, the keystore in the phone app; the last 15, kept under 1 KB because iOS limits a keystore value to 2048 bytes). Refreshing, reconnecting, returning to the tab or reopening the app doesn't signal again, and two tabs show one notification (it is tagged with the call). If the desk undoes the call and calls again, that is a new call and is signalled again, even if the app missed the undo in between. A ticket that was called while the app was closed is signalled when the app next opens, if it is still being called. If storage can't be read or written, the failure is logged and a call is signalled once while the app or page stays open.

## 6. Clinic Tab and Close Day (`QM-67`)

The provider's **Clinic** tab is where a new owner sets up: one card per location, with an "Accepting patients" switch, Edit, Close day / Reopen, and the location's operators. The same Close day / Reopen control sits at the top of the desk for operators and providers.

```text
Clinic                                   Queue (desk)
┌──────────────────────────────────┐     ┌──────────────────────────────────┐
│ Rao Clinic OPD            [Edit] │     │ Open. Visitors can join the      │
│ 12 Link Road, Mumbai             │     │ queue.               [Close day] │
│ Turn alert when 3 are ahead      │     ├──────────────────────────────────┤
│ Accepting patients        (  ●)  │     │ Close for today? 2 people still  │
│ Open. Visitors can join the      │     │ waiting will lose their place... │
│ queue.               [Close day] │     │ [Close day]  [Keep open]         │
└──────────────────────────────────┘     └──────────────────────────────────┘
[Add another location]
```

| State | Clinic tab | Close day / Reopen |
| :--- | :--- | :--- |
| Loading | Spinner, "Loading your clinic..." | Button shows "Closing..." / "Reopening..." |
| Empty | "Add your first location" with the form in place | Not shown without a location |
| Error | Message and "Try again"; form problems appear next to their field | Message under the control; the queue is unchanged |
| Success | Location cards; a saved or added location is announced | "Closed for today. N waiting tickets were expired." with Reopen |

- A provider with no location sees "You have no locations yet" and a **Set up your clinic** button on the Queue tab, instead of "Ask your provider to add you."
- The location form has name, optional address and the turn-alert distance (1 to 20). A new location takes the device's time zone.
- Close day always asks first and says how many people are waiting. A closed day reads "Closed for today. Opens again tomorrow." When the provider's switch is off it reads "Not accepting new patients."; Close day is still offered, to close out the tickets still waiting. Reopening lets people join again (while the switch is on) but does not give back the places that were lost. Reopen leaves the switch alone: with the switch off it reads "Reopened, but not accepting new patients until Accepting patients is turned on." (QM-137).
- On the Clinic tab and the desk alike, an open queue and the message after Reopen follow the clinic's review status from `/auth/me`: pending says "Visitors can join once your clinic is approved."; rejected or suspended says visitors can't see the clinic, so they can't join (QM-135, QM-138). The message after Close day or Reopen stays while the location is still in the state it led to, and is reworded when Refresh or pull-to-refresh re-reads a changed status, with no reload (QM-144).
- **Walk-in alert note (QM-133):** while the clinic's review status from `/auth/me` is pending, rejected or suspended, the desk's walk-in form shows "Text alerts start once your clinic is approved." (14px, muted) under "Visitor agrees to turn alerts by SMS" (the channel from `alerts.channel`, or "by text message" when the API doesn't say; `QM-222`), since such a clinic sends no alerts (QM-81). The switch stays enabled (product decision, 2026-12-11): the visitor's consent is recorded with the ticket, and once the clinic is approved and they have confirmed their phone (QM-215) their alerts go out at the next queue change at that location (approval itself sends nothing; a ticket already called under review gets no "your turn" alert). Screen readers hear the note with the switch, "Visitor agrees to turn alerts by SMS. Text alerts start once your clinic is approved.", and not again on its own. An approved clinic sees no note; until the status is read, or if it can't be, the desk shows none, as it keeps the approved wording (QM-138). The note shows with the switch. A clinic under review can't send desk codes either, so Send code isn't offered (QM-215).
- The result of every action is announced to screen readers; the confirmation is an alert.

### Operators (`QM-67`)

Each location card ends with an **Operators** section, for the provider only. There is no "delete location" in the app.

```text
Operators
Meera                         [Remove]
meera@clinic.com
Arjun        [Send new link]  [Remove]
arjun@clinic.com
Invite pending. They have not set a password yet.
[Invite an operator]
```

| State | Operators section |
| :--- | :--- |
| Loading | Spinner, "Loading operators..." |
| Empty | "No operators yet. You can run this queue yourself from the Queue tab. To hand the desk to someone else, invite them by email..." with **Invite an operator** |
| Error | Message and "Try again"; an invite or removal that fails shows its reason next to the form or the row, and nothing changes |
| Success | Rows with name, email and, until a password is set, the invite's state; the outcome of an invite or removal is announced |

- **Invite** asks for a name and an email. No password is typed or shown: the invitee gets an emailed link that works once and expires in 72 hours, and sets their own on the web app's "Set your password" screen.
- A row whose invite is pending offers **Send new link**, which makes the earlier link stop working. A row with no working link (expired, or the email could not be sent) reads "No working invite link. Send a new one."; an unsent email is also reported in amber when it happens.
- An email that belongs to a visitor, a clinic owner or another clinic's operator is refused with a message that says to use a different address.
- **Remove** asks first: "Remove Meera from Rao Clinic OPD? They are signed out on every device and can no longer see or run this queue. You can invite them again later." Inviting them again restores access with the password they already have. Removing someone who never set a password deletes the unused account.
- A removed operator with the desk open sees "You no longer have access to Rao Clinic OPD. Ask your provider if this is a mistake." and the desk stops reconnecting. The same line shows if they tap Call next, Issue token, a status button, Close day or Reopen before the stream notices (QM-149), instead of "Service location not found".
- A desk action's answer, and the access-lost line, show only at the location they were for. If the operator picks another location before the answer lands, its error, Undo offer, issued-token card or access-lost line doesn't show on the new one, and an error already showing goes. A walk-in issued meanwhile still clears the form and is announced with its location's name (QM-153). The new location also shows a note under the location picker (on a phone the walk-in form is below the queue), "Token N issued to <name> at <location>.", with a Dismiss button that returns focus to the Name field; it goes on Dismiss, the next walk-in submission or the next location pick, and screen readers hear it once, when it appears (QM-156).

## 7. Finding a Clinic (`QM-86`)

The visitor's Queue tab lists open clinics by name, 20 at a time, under a search field. Every listed clinic can be reached by searching or by **Show more clinics**.

```text
Join a queue
Search clinics
┌──────────────────────────┐ ┌───────┐
│ aarey                    │ │ Clear │
└──────────────────────────┘ └───────┘
By name, area, road or landmark
┌──────────────────────────────────────┐
│ Aarey Hospital          [Join queue] │
│ Aarey Road, Goregaon East            │
├──────────────────────────────────────┤
│ Rathi Clinic            [Join queue] │
│ Near Aarey Colony gate               │
└──────────────────────────────────────┘
Showing the first 20 clinics matching "aarey". More are available.
[Show more clinics]
```

| State | Behavior |
| :--- | :--- |
| Loading | Spinner with "Loading clinics..." or "Searching clinics..." in place of the list. The search field stays on screen and keeps focus |
| Empty | With a search: `No clinics match "..."`, a hint, and **Clear search**. Without one: "No queues are open right now. Check back later." |
| Error | The message and **Try again** in place of the list. If only Show more fails, the rows already shown stay and the message appears under the button |
| Success | Rows of name and address with **Join queue**, a count line, and **Show more clinics** while more exist |

- The field has a visible label, "Search clinics", and a hint. It searches the clinic name and address; every word typed must appear in one of them, in any letter case. The search is sent 350 ms after typing stops, and an answer to an older search is dropped. At most 80 characters and the first 8 different words are sent, and the count line quotes the search as sent.
- **Clear** appears beside the field while it holds text; it empties the field, reloads the full list and returns focus to the field.
- **Show more clinics** is a button, not infinite scroll, so it works the same with a keyboard, a screen reader and on web. It adds the next page under the rows already shown.
- Screen readers hear the result of each search and each Show more ("Showing all 6 clinics matching "dental".", "20 more clinics loaded. Showing the first 40 clinics. More are available."). The same sentence is shown under the list. The first load of the tab is not announced.
- Each row's button is named for its clinic ("Join queue at Aarey Hospital").
- A visitor holds at most 3 active tickets across all clinics (`QM-74`). Joining a fourth is refused, and the row whose **Join queue** was tapped shows, under the clinic's name and address and announced to screen readers: "You can hold up to 3 tickets at once. Leave one to join another." The note goes when the visitor taps Join again, or once one of their tickets ends, however it ends (they leave, the desk finishes it, Close day). Other join failures still show in the error box at the top of the screen.
- A clinic where the visitor already holds a ticket is left out of the rows, and out of the counts shown and announced. If every row loaded so far is such a clinic and more exist, a line says so above **Show more clinics**. If a search finds only such clinics, the screen says that instead of "No clinics match".
- A search, Show more and the silent refresh never overtake one another: a refresh does not start while either of the others is out, and its answer is dropped if either has started since. A refresh held back or dropped this way is not lost: one refresh runs as soon as the search or Show more has finished, whether it worked or not.
- Too many requests from one address in a minute (600) shows the error state with **Try again**. Joining or leaving a queue, and every live update at a clinic where the visitor holds a ticket, re-reads the rows on screen in place: the search and the number of rows loaded are kept, a clinic that has closed drops out and one that has opened appears. This refresh is silent. Live updates re-read the list at most once every 15 seconds per phone, and 15 seconds per page when Show more has grown it past 100 rows (`QM-102`): the first update after a quiet spell re-reads at once, and the updates of a burst share one re-read when the 15 seconds have passed, so 100 phones on one address in a moving queue send at most 400 requests a minute. A join or leave re-reads at once.

## 8. Update Required (`QM-116`)

Shown only in the **phone app**, when the API answers any call with `426 APP_UPDATE_REQUIRED` because the app is older than the service's minimum version ([ADR-005](../02-architecture/ADR-005-Minimum-App-Version.md)). **The web app never shows it**: it is always current and sends no version.

```text
+--------------------------------------+
|                                      |
|  Update required                     |
|                                      |
|  This version of Queue Manager is    |
|  no longer supported. Get the latest |
|  version to carry on.                |
|                                      |
|  Your place in the queue and your    |
|  sign-in are kept.                   |
|                                      |
|  [ Get the latest version ]          |
|  [ Try again ]                       |
|                                      |
+--------------------------------------+
```

| State | Behaviour |
| :--- | :--- |
| Default | Covers every screen, header included, centred in a 420px column. The screens underneath are hidden: nothing behind it can be seen, touched or reached by a screen reader (`QM-119`). The slow-server banner isn't shown over it. |
| Get the latest version | Opens the link the API gives (`APP_UPDATE_URL`, else the web app). If the phone can't open it, a line says "Couldn't open the link. Open <link> in your browser." (selectable). With no link at all, the button is replaced by "Ask the clinic where to get the latest version of the app." |
| Try again (loading) | Reads "Checking..." while the app asks its update channel for an over-the-air update. If one downloads, the app restarts on it. |
| Try again (no update) | The screen closes and the app's screens load afresh from the home screen, still signed in (the ticket shows again); if the API still says the app is too old, the screen comes back on its next call. |
| Error | Errors behind the screen (the refused call) are not shown separately; the screen is the error state. |

- The visitor's ticket and sign-in are untouched: nothing here signs out or leaves a queue, and a session refresh answered `426` keeps the session.
- Shown once however many calls are refused; it never flickers or loops. Android's back button does nothing while it shows.
- **Accessibility:** "Update required" is a heading and the first thing read; both buttons are at least 44px high with visible names; the screen is a modal dialog for TalkBack, VoiceOver and browsers: only its heading, text and buttons can be reached.
- **Older apps** (before QM-116) can't show this screen. If the owner turns on `BLOCK_UNVERSIONED_APPS`, they show their usual error or the API's message "This version of Queue Manager is no longer supported. Update the app to carry on."

## 9. Confirming the Email at Sign-up (`QM-112`)

Sign-up creates no account until the person opens the link emailed to the address. The same screens run in the native app; the link always opens the web app.

```mermaid
flowchart TD
  R[Create account form] -->|202| C[Check your email]
  R -->|409 EMAIL_EXISTS| RE[Form error: sign in or reset]
  C -->|Send a new link| C
  C -->|Use a different email| R
  M[Email link /verify-email?token=...] --> V[Confirm your email]
  V -->|password + Confirm my email, 200| D[Email confirmed: Sign in]
  V -->|PASSWORD_MISMATCH| V
  V -->|USED| VU[Already confirmed: Sign in]
  V -->|EXPIRED| VE[Expired: Create your account again]
  V -->|INVALID| VI[Doesn't work: use the latest email, or sign in]
  V -->|EMAIL_EXISTS| VX[Address has an account: Reset your password]
  L[Sign in] -->|403 EMAIL_NOT_VERIFIED| C2[Check your email, from sign-in]
  C2 -->|Back to sign in| L
```

```text
Check your email                           Confirm your email
──────────────────────────────────         ──────────────────────────────────
We've sent a link to asha@example.com.     Confirm this email address to
Open it and enter the password you just     Enter the password you chose when you
chose to create your account, then sign    signed up to confirm this address and
in.                                        create your account.

The link works once and expires in         Password  [••••••••••]
                                           [ Confirm my email ]
24 hours. If it hasn't arrived after a
few minutes, check your spam folder or     ── after the tap ──
send a new one.                            Email confirmed
                                           Your email is confirmed and your
[ Send a new link ]                        account is ready. Sign in to
[ Use a different email ]                  continue.
      Already confirmed? Sign in           Sign in
```

| State | Check your email | Confirm your email |
| :--- | :--- | :--- |
| Default | The address, the 24-hour hint, **Send a new link**, and a way back to the form | A sentence, a **Password** field (the one chosen at sign-up) and **Confirm my email**. Nothing happens until the tap, so a mail scanner opening the link doesn't use it up, and the link alone never creates an account |
| Loading | "Sending..." on the button; a second tap is ignored | "Confirming..." on the button; a second tap is ignored |
| Success | "We've sent a new link if your sign-up is still waiting. Earlier links no longer work." The same text whatever the API found, so it reveals nothing | "Email confirmed" and **Sign in** |
| Error | 429: "Too many requests. Wait a minute…"; no connection: its message. The button stays | An empty password: a field error. A wrong one: "That isn't the password you chose when you signed up…", the form stays (5 tries per 15 minutes, then "Wait 15 minutes"). Each unusable link says what to do next (diagram above) with one button to that step. A server or network problem keeps the form for a retry |

- **Sign in before confirming**: the right password for a waiting sign-up shows the "Check your email" state ("Confirm your email address before you sign in…") with **Send a new link** and **Back to sign in**. A wrong password gets the usual "don't match" message, so nothing is revealed to someone without the password.
- **New link**: sent for the sign-up made with the email and password just entered; the app keeps them in memory only while this state is on screen. Each sign-up gets 3 new links an hour; past that the answer is the same. An address holds at most 3 waiting sign-ups; past that a new one isn't stored or emailed, with the same "Check your email" answer, until the earlier ones lapse (24 hours at most).
- **Accessibility**: each state has a heading; the result line is a polite live region and is announced again after each tap; errors use the alert role. The used, expired or unusable token is removed from the address bar and history.
- **Copy rules**: no message says whether an address has an account, except the sign-up form's `409` (capped per network, `QM-76`) and the confirmation link itself, which only the address's owner has.

## 10. Verifying the Phone (`QM-214`, ADR-008)

On Profile, when `GET /auth/me` answers `alerts.phoneVerification: true` and the account is a visitor, the phone changes only through a one-time code. Staff, an older API, or verification not configured: the phone field and **Save phone** stay as before.

```
Turn alerts
Phone number [ 98765 43210        ]   We text a one-time code to confirm it's yours ...
Not verified yet. Verify it to get text alerts.      (or: Verified. Text alerts go to this number.)
[ Send code ]

        -- after Send code --
We've sent a 6-digit code to +919876543210 if it can receive one. If a code doesn't arrive in a
minute, check the number and try again.
6-digit code [ ______ ]
[ Verify ]   [ Resend code in 42 s ]   [ Change number ]
```

States:

- **Default:** the saved number and whether it is verified. Send code checks it is an Indian mobile first ("Enter an Indian mobile number.").
- **Loading:** Send code reads "Sending...", Verify reads "Checking..."; a second press does nothing.
- **Code step:** the code field takes focus (numeric keyboard, one-time-code autofill). Resend is disabled for 60 s, counting down. Change number goes back to the number.
- **Error**, shown under the field: "That code isn't right. Check it and try again.", "That code has expired or can't be used any more. Ask for a new code.", "Phone verification isn't available right now. Try again later.", or the connection error.
- **Rate limited:** "You've asked for a code recently. Try again in 40 seconds." or "Too many tries. Try again in 10 minutes.", from the API's `retryAfterSeconds`.
- **Done:** "Phone number verified." and the status line says verified.

The start always answers the same, so the screen never says whether a code went out ("if it can receive one").

**Joining with alerts and an unverified phone** (`400 PHONE_NOT_VERIFIED`): the Queue tab's error box shows the server's message, "Verify your phone on the Profile tab to get text alerts, or join without them.", with **Go to Profile** in place of Try again. Installed apps without the flow show the same message.
