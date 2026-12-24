import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Platform, TextInput } from "react-native";
import type { QueueEntryDto } from "@qm/shared";
import type { UndoOffer } from "./deskController";
import { isTypingTarget } from "./deskShortcuts";
import { rowAfterUndo } from "./deskUndo";

/** Where the desk is moving keyboard focus: its Undo button, a row's first action, its Turn off alerts or that question's confirm button, or Refresh. */
export type FocusTarget = { to: "undo" } | { to: "row" | "alertsOff" | "confirmAlertsOff"; entryId: string } | { to: "refresh" };

/** What has focus in the browser; the mobile tsconfig has no DOM lib, so it is reached via globalThis. */
function browserFocus(): unknown {
  return (globalThis as { document?: { activeElement?: unknown } }).document?.activeElement ?? null;
}

/** Whether the operator is typing in a field, so nothing may take focus. React Native Web's TextInput.State can't say. */
export function operatorIsTyping(): boolean {
  if (Platform.OS === "web") return isTypingTarget(browserFocus());
  return Boolean(TextInput.State?.currentlyFocusedInput?.());
}

/**
 * QM-210: keyboard focus follows the desk's Undo offer. A No-show takes its row out of the list and
 * Start swaps itself for Complete, so the button pressed goes, and Android sent focus on to the walk-in
 * Name field, below the Undo bar. Now focus moves to Undo when an offer appears while a keyboard is in
 * use; screen readers already hear the offer announced. When the offer goes from under focus, focus
 * moves to the token's row (an undo brings it back with its refresh), or the row now in its place,
 * or Refresh with no rows left.
 *
 * On Android this rests on the pressed button and Undo staying enabled while the request runs (Button's
 * loading and busy): a disabled view loses focus, and can't be given it.
 *
 * The screen calls `holdFocus` as an action's button is pressed. It gives `focusTarget` to the matching Button's takeFocus, `undoButton` to the Undo button,
 * `onQueueFocusChange` to a FocusWithin around the queue and `onDeskTouchStart` to the screen's root
 * View. A request ends once focus lands in the queue, or when the action it waited on settles without
 * its row.
 */
export function useUndoFocus({
  undo,
  entries,
  updatingEntryId,
}: {
  undo: UndoOffer | null;
  entries: readonly QueueEntryDto[];
  updatingEntryId: string | null;
}) {
  const [focusTarget, setFocusTarget] = useState<FocusTarget | null>(null);
  const [undoFocused, setUndoFocused] = useState(false);
  const keyboardInQueue = useRef(false);
  /** `keyboardInQueue` as it was when `holdFocus` was last called, until a touch: whether that action was keyed. */
  const heldInQueue = useRef(false);
  const shownUndo = useRef<UndoOffer | null>(null);

  /**
   * Whether focus may move once an action is done: never while the operator is typing in a field. On the
   * web that is all (Safari moves no focus on a click, and a shortcut key acts from anywhere). Natively,
   * focus must also have been in the queue when the action was pressed, which on Android means it was
   * keyed: a tap gives a view no focus. As of the press, since a live update may take the row, and the
   * focus on it, away before the answer.
   */
  const mayMoveFocus = () => !operatorIsTyping() && (Platform.OS === "web" || heldInQueue.current);

  // A layout effect: it reads focus as it was when the offer came or went, before the native views change
  // and Android's blur for a removed Undo arrives.
  useLayoutEffect(() => {
    const before = shownUndo.current;
    shownUndo.current = undo;
    if (undo === before) return;
    if (undo) {
      setFocusTarget(mayMoveFocus() ? { to: "undo" } : null);
      return;
    }
    // The offer went. `undoFocused` is as of this render, before any blur its removal sends.
    setUndoFocused(false);
    if (!before || !undoFocused || !keyboardInQueue.current) {
      setFocusTarget(null);
      return;
    }
    // An undo's bar goes as soon as it is saved (setStatus drops it before its refresh), before the
    // refresh brings the row back.
    const entryId =
      updatingEntryId === before.entryId
        ? before.entryId
        : rowAfterUndo(entries.map((e) => e.id), before.entryId, before.anchor);
    setFocusTarget(entryId ? { to: "row", entryId } : { to: "refresh" });
    // Only a new or ended offer moves focus; the rest is read as of that render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [undo]);

  // Once the desk's request settles, a row that still isn't listed (its refresh failed) won't take focus later.
  useEffect(() => {
    if (updatingEntryId !== null) return;
    setFocusTarget((target) => (target && "entryId" in target && !entries.some((e) => e.id === target.entryId) ? null : target));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [updatingEntryId]);

  return {
    focusTarget,
    /**
     * QM-227: for a control that may go while it does its work, which on Android sends focus to the first
     * control on the page. Call this as it is pressed, and the result once that is done, to move focus to
     * the target under the rule above. A touch in between cancels it.
     */
    holdFocus() {
      heldInQueue.current = keyboardInQueue.current;
      return (target: FocusTarget) => {
        if (mayMoveFocus()) setFocusTarget(target);
      };
    },
    onQueueFocusChange: (focused: boolean) => {
      keyboardInQueue.current = focused;
      if (focused) setFocusTarget(null);
    },
    /**
     * A touch anywhere on the desk: the operator has left the keyboard. A view that took focus through
     * hasTVPreferredFocus stays focusable in touch mode, so Android keeps its focus and sends no blur
     * when touch mode starts. Without this, after a tap (on Undo, a No-show, Call next or a walk-in
     * chip) the expiring offer or the next one would still move focus and show the ring. Touch events
     * bubble through the React tree, so the root sees them even if Fabric flattens its View.
     */
    onDeskTouchStart: () => {
      keyboardInQueue.current = false;
      heldInQueue.current = false;
    },
    undoButton: {
      takeFocus: focusTarget?.to === "undo",
      onFocus: () => setUndoFocused(true),
      onBlur: () => setUndoFocused(false),
    },
  };
}
