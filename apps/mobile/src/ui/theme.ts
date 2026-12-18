/**
 * Q Clock design system tokens (QM-51 / QM-52). See docs/01-product/Design-System.md.
 * The token number is the product: Big Shoulders Display (condensed, signage-like) is used for
 * numbers only, inside a quiet Instrument Sans UI. Teal is reserved for "live / your turn".
 * Plain module (no React Native imports) so it can be unit-tested and shared.
 */

export const colors = {
  ink: "#0f172a", // text, primary buttons, the Now serving board
  paper: "#f4f7f9", // app background (cool, not cream)
  surface: "#ffffff", // grouped content
  line: "#dbe3ea", // dividers (decorative; not a control boundary)
  controlBorder: "#7c8b9b", // input borders: ≥3:1 on surface and paper (WCAG 1.4.11)
  muted: "#5b6b7c", // secondary text
  teal: "#2dd4bf", // live / your-turn fills (never decoration)
  tealText: "#0f766e", // teal for text on light backgrounds (AA)
  tealWash: "#ccfbf1", // light teal surface behind teal text
  amber: "#b45309", // called / in progress
  amberWash: "#fef3c7",
  rose: "#be123c", // no-show, errors, destructive
  roseWash: "#ffe4e6",
  neutralWash: "#e8eef3", // neutral pill background
  onInk: "#ffffff", // text on ink
} as const;

export type ColorToken = keyof typeof colors;

/** Font family names registered with expo-font in app/_layout.tsx. */
export const fonts = {
  display: "BigShouldersDisplay_800ExtraBold", // numbers only: tokens, counts, KPIs
  displayBold: "BigShouldersDisplay_700Bold",
  body: "InstrumentSans_400Regular",
  medium: "InstrumentSans_500Medium",
  semibold: "InstrumentSans_600SemiBold",
} as const;

/** Smallest text size (px) anywhere in the UI: status pills, field hints and errors included (QM-77). */
export const minTextSize = 14;

/**
 * Type scale (px). Display sizes are for Big Shoulders numerals. There is no size below `small`:
 * the 12px `caption` used by pills, hints and errors was too small to read (QM-77).
 */
export const type = {
  small: minTextSize,
  body: 16,
  title: 20,
  heading: 28,
  display: { s: 48, m: 72, l: 128 },
} as const;

export const space = { xs: 4, s: 8, m: 12, l: 16, xl: 24, xxl: 32 } as const;

/** Radius by hierarchy, not one radius everywhere. */
export const radius = { control: 10, row: 12, panel: 16, pill: 999 } as const;

/** Minimum touch target (px). */
export const touchTarget = 44;

/** WCAG 2.x contrast ratio between two #rrggbb colours. */
export function contrastRatio(foreground: string, background: string): number {
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
    const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    return 0.2126 * lin(r!) + 0.7152 * lin(g!) + 0.0722 * lin(b!);
  };
  const [hi, lo] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (hi! + 0.05) / (lo! + 0.05);
}

/** Every text/background pair the components use; each must meet WCAG AA (theme.test.ts). */
export const textPairs: ReadonlyArray<readonly [string, string, string]> = [
  ["ink on paper", colors.ink, colors.paper],
  ["ink on surface", colors.ink, colors.surface],
  ["muted on paper", colors.muted, colors.paper],
  ["muted on surface", colors.muted, colors.surface],
  ["tealText on surface", colors.tealText, colors.surface],
  ["tealText on paper", colors.tealText, colors.paper],
  ["onInk on ink (primary button, board)", colors.onInk, colors.ink],
  ["ink on teal (live fill)", colors.ink, colors.teal],
  ["onInk on rose (danger button)", colors.onInk, colors.rose],
  ["rose on surface (errors)", colors.rose, colors.surface],
  ["rose on paper (field errors on Screen)", colors.rose, colors.paper],
  ["amber on surface", colors.amber, colors.surface],
  ["amber on paper", colors.amber, colors.paper],
  ["muted placeholder on surface (inputs)", colors.muted, colors.surface],
  ["muted on neutralWash (unselected tabs, done pills)", colors.muted, colors.neutralWash],
  ["ink on neutralWash (neutral pills)", colors.ink, colors.neutralWash],
];

/** Non-text pairs (form-control boundaries, focus ring); each must meet 3:1 (WCAG 1.4.11). */
export const nonTextPairs: ReadonlyArray<readonly [string, string, string]> = [
  ["input border on surface", colors.controlBorder, colors.surface],
  ["input border on paper", colors.controlBorder, colors.paper],
  ["focus ring (ink) on surface", colors.ink, colors.surface],
  ["focus ring (ink) on paper", colors.ink, colors.paper],
  ["focus ring on a DarkSurface (onInk) on ink", colors.onInk, colors.ink],
  ["mix bar: walk-in (controlBorder) next to online (ink)", colors.controlBorder, colors.ink],
];
