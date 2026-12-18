# Design System: Q Clock (`QM-51`)

> **Idea**: the token number is the product. In OPDs and railway halls, the thing everyone watches is the token display board. Queue Manager's numbers should read like that board: big, condensed and readable at a glance. The UI around them stays quiet.
> Brand mark and colours: [Brand-Guide.md](Brand-Guide.md). Code: `apps/mobile/src/ui/`.

## Tokens (`src/ui/theme.ts`)

| Token | Hex | Role |
| :--- | :--- | :--- |
| `ink` | `#0f172a` | Text, primary buttons, the Now serving board |
| `paper` | `#f4f7f9` | App background (cool, not cream) |
| `surface` | `#ffffff` | Grouped content, inputs |
| `line` | `#dbe3ea` | Dividers (decorative only) |
| `controlBorder` | `#7c8b9b` | Input borders: at least 3:1 on surface and paper (WCAG 1.4.11) |
| `muted` | `#5b6b7c` | Secondary text |
| `teal` / `tealText` / `tealWash` | `#2dd4bf` / `#0f766e` / `#ccfbf1` | **Live and "your turn" only**: fills, text on light, and the pill background. Never decoration |
| `amber` / `amberWash` | `#b45309` / `#fef3c7` | Called / in progress |
| `rose` / `roseWash` | `#be123c` / `#ffe4e6` | No-show, errors, destructive actions |

Every text/background pair the components use is listed in `textPairs` and checked for **WCAG AA (≥4.5:1)** in `theme.test.ts`. Control boundaries and the focus ring are listed in `nonTextPairs` and checked for **≥3:1** (WCAG 1.4.11). Add new pairs whenever a component introduces one.

**Type**:
- **Big Shoulders Display** 800/700 (`fonts.display`), for **numbers only**: tokens, people ahead, counts and KPIs, always with tabular figures.
- **Instrument Sans** 400/500/600, for everything else.
- **Scale**: 14 / 16 / 20 / 28; display 48 / 72 / 128. **Nothing is smaller than 14px** (`minTextSize`, checked in `theme.test.ts`): the 12px `caption` size that status pills, field hints and errors used was removed in `QM-77`; they use `small` (14).
- **Loading**: fonts load through `expo-font` in `app/_layout.tsx` using per-weight imports (5 files, about 410 KB). The splash screen holds until they're ready, and the app falls back to system fonts if they fail.

**Space**: 4 / 8 / 12 / 16 / 24 / 32. **Radius** varies by hierarchy: control 10, row 12, panel 16, pill fully rounded. **Touch target**: at least 44px.

## Components (`src/ui/components.tsx`)

| Component | Use |
| :--- | :--- |
| `Screen` | Page scaffold: paper ground, a centred column (720px; `wide` gives 1120px for the staff desk and insights), scrolls when tall |
| `Button` | `primary` (ink), `secondary` (outlined), `danger` (rose). Has `loading` + `loadingLabel` (spinner, `aria-busy`, full-contrast text) and `disabled` (dimmed) |
| `TextField` | **Visible label** above the input (labels are never placeholders), plus optional `hint`, and an `error` announced as an alert. The hint or error is also the input's accessibility hint. The focus ring is a 2px ink border; `containerStyle` styles the wrapper |
| `FocusPressable` | Every pressable control (`Button` uses it, as do tabs, links and the register role cards). On Android it draws the keyboard focus ring (below) while it has focus |
| `Chip` | One option of a radio group (gender, location, period): outlined, ink when selected |
| `SwitchRow` | A switch with its visible text; when the switch has keyboard focus, the whole row shows the focus ring. On Android the row itself is the switch (`QM-208`): one `FocusPressable` with the switch role and state that toggles on a tap anywhere on it, Enter or Space, with the switch drawn (ink track when on, control-border track when off), because React Native's native Android `Switch` takes keyboard focus without reporting it. iOS and the web keep the native switch |
| `FocusGroup` | Content that reads as one screen-reader and keyboard stop, such as a queue row's token and name, the token ring or a stat. Shows the focus ring when focused |
| `TextLink` (`src/ui/TextLink.tsx`) | A standalone underlined link ("Forgot your password?", "Privacy policy"): a `FocusPressable` under expo-router's `Link`, so it shows the focus ring. A link inside a sentence stays a nested `Link` |
| `StatusPill` | Queue status as a sentence-case pill (`statusPill()`): Waiting, Turn is near (teal, the only live state), In progress (amber), Done, Left queue, No-show (rose) |
| `Numeral` | A board-style numeral in the display face |

**Keyboard focus ring (`QM-206`)**: Android draws no focus highlight for React Native views, so `FocusPressable` (and `Button`, `Chip` and `TextLink`, built on it), `SwitchRow` and `FocusGroup` draw a 2px ink outline, 2px outside the control, while they have keyboard focus (a hardware keyboard, the D-pad or switch access). A tap never shows it: React Native's views don't take focus in touch mode. On the web the browser's own `:focus-visible` ring shows instead, so these components draw none there. A new focusable control is built from one of them, never a bare `Pressable`, `accessible` View or standalone `<Link style>`.

**Focus ring on a dark surface (`QM-209`)**: the ink ring can't be seen on ink (1:1), so a box painted ink, such as the desk's Now serving / Up next board and its Undo bar, wraps everything it holds in `DarkSurface`. Every focusable control inside draws the ring in `onInk` instead: 17.85:1 on ink, against ink's 17.85:1 on surface and 16.59:1 on paper, all above the 3:1 WCAG 1.4.11 asks of a focus indicator (`nonTextPairs` in `theme.ts`). `DarkSurface` adds no view, so it changes neither layout nor Android's focus order. The ring sits 2px outside the control, so it's the surface behind the control that counts, not the control's own fill: an ink primary button or a selected chip on paper keeps the ink ring. Any new ink-painted box with controls in it uses `DarkSurface`; a light box painted inside one wraps its own content in `<DarkSurface dark={false}>` to go back to the ink ring; and a new surface colour adds its ring pair to `nonTextPairs`.

## Rules

- **Teal means live.** Use it only for "your turn is near" and live-sync states, never for decoration or generic links.
- **One bold element per screen**: the token ring on the visitor queue, the Now serving board on the desk. Keep everything around it quiet.
- **No generic kit**:
  - no identical rounded cards for every block (prefer rows on one surface)
  - no middle-dot status strings (use `StatusPill`)
  - no all-caps labels
  - no arrows appended to button text
- **Copy**: sentence case, and buttons name the action ("Join queue", "Call next", "Save phone"). Errors say what happened and how to fix it.
- **Motion**: only in response to the user or to show a live change (the ring filling as the queue moves), and always disabled under reduced motion.
- **Dark mode**: the tokens are structured for it. It's a follow-up after the light theme ships.
