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
| Live / stale | A "Reconnecting…" banner appears while on polling fallback and clears when the stream resumes |

## 4. Accessibility & Keyboard

- **Keyboard:** every action is reachable with Tab, and the focus order follows the visual order.
- **Focus ring:** always visible, never removed with `outline: none` alone.
- **Forms:** Enter submits the form; Esc closes dialogs.
- **Semantic roles:** use `accessibilityRole` (renders as semantic HTML via react-native-web), labels on all inputs, and headings for each screen title.
- **Live updates:** queue position changes are announced with `aria-live="polite"`, via `accessibilityLiveRegion` on web.
- **Sizing:** targets are at least 44×44px; colour contrast meets WCAG AA.
- **Page titles:** each route sets `document.title`, e.g. "Login · Queue Manager".

## 5. Web-Specific Notes

- **Sessions (ADR-003, `QM-60`):** a browser reload keeps the user signed in (refresh token in the tab's `sessionStorage`), while closing the tab ends the session. Sessions refresh automatically before the 15-minute access token runs out. If the session can't be renewed, the welcome screen says "Your session ended. Sign in again to continue."
- **No push on web:** turn alerts arrive by SMS/WhatsApp, and the queue screen says so.

## 6. Clinic Tab and Close Day (`QM-67`)

The provider's **Clinic** tab is where a new owner sets up: one card per location, with an "Accepting patients" switch, Edit, and Close day / Reopen. The same Close day / Reopen control sits at the top of the desk for operators and providers.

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
- Close day always asks first and says how many people are waiting. A closed day reads "Closed for today. Opens again tomorrow." When the provider's switch is off it reads "Not accepting new patients."; Close day is still offered, to close out the tickets still waiting. Reopening lets people join again but does not give back the places that were lost.
- The result of every action is announced to screen readers; the confirmation is an alert.
