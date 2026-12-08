/**
 * Desk keyboard shortcuts (QM-73), web only. Plain module so the key rules can be tested;
 * `useDeskShortcuts` listens for keys and `OperatorQueueView` decides what each one does.
 *
 * Single keys with no modifier, like Gmail's. They are ignored while the operator types in a
 * field, so a name with an "n" in it never calls the next token. Keys the browser or a screen
 * reader uses are left alone: `/` and `'` (Firefox quick find), F6, Space and Enter.
 */
export type DeskShortcut =
  | "callNext"
  | "start"
  | "complete"
  | "noShow"
  | "undo"
  | "walkIn"
  | "refresh"
  | "toggleChime"
  | "toggleHelp"
  | "escape";

/** What the help panel lists, in this order. */
export const DESK_SHORTCUTS: ReadonlyArray<{ key: string; label: string; action: Exclude<DeskShortcut, "escape"> }> = [
  { key: "N", label: "Call next", action: "callNext" },
  { key: "S", label: "Start the next token in line", action: "start" },
  { key: "C", label: "Complete the token being served", action: "complete" },
  { key: "X", label: "Mark the token on the board as no-show (can be undone)", action: "noShow" },
  { key: "U", label: "Undo the last action", action: "undo" },
  { key: "W", label: "Go to the walk-in Name field", action: "walkIn" },
  { key: "R", label: "Refresh the queue", action: "refresh" },
  { key: "M", label: "Turn the new-arrival chime off or on", action: "toggleChime" },
  { key: "?", label: "Show or hide this list", action: "toggleHelp" },
];

const BY_KEY: Record<string, DeskShortcut> = Object.fromEntries(
  DESK_SHORTCUTS.filter((s) => s.key !== "?").map((s) => [s.key.toLowerCase(), s.action]),
);

/** The parts of a browser KeyboardEvent that matter here. */
export interface KeyLike {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  repeat?: boolean;
  target?: unknown;
}

/** Input types that take no typing, so a shortcut still works while one has focus (e.g. a switch). */
const NON_TEXT_INPUTS = new Set(["checkbox", "radio", "button", "submit", "reset", "range", "color", "file"]);

/** True when focus is somewhere the operator types: a text input, textarea, select or editable element. */
export function isTypingTarget(target: unknown): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as { tagName?: unknown; type?: unknown; isContentEditable?: unknown };
  if (el.isContentEditable === true) return true;
  const tag = typeof el.tagName === "string" ? el.tagName.toUpperCase() : "";
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT") return !NON_TEXT_INPUTS.has(typeof el.type === "string" ? el.type.toLowerCase() : "text");
  return false;
}

/**
 * The shortcut a key press asks for, or null. Ctrl, Cmd and Alt combinations belong to the
 * browser; a held-down key fires once. Shift is allowed: `?` is Shift+/ and Caps Lock gives "N".
 * Esc also works inside a field, since it only closes things.
 */
export function shortcutFor(e: KeyLike): DeskShortcut | null {
  if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return null;
  if (e.key === "Escape") return "escape";
  if (isTypingTarget(e.target)) return null;
  if (e.key === "?") return "toggleHelp";
  if (e.key.length !== 1) return null;
  return BY_KEY[e.key.toLowerCase()] ?? null;
}
