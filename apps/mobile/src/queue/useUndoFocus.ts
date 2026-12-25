import { useLayoutEffect, useRef, useState } from "react";
import { Platform, TextInput, type GestureResponderEvent } from "react-native";
import type { QueueEntryDto } from "@qm/shared";
import type { UndoOffer } from "./deskController";
import { isTypingTarget } from "./deskShortcuts";
import { rowAfterUndo, undoAnchor } from "./deskUndo";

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
 * QM-210: keyboard focus on the desk after an action. A No-show takes its row out of the list and Start
 * swaps itself for Complete, so the button pressed goes, and Android then gives focus to the first control
 * on the page, far from the Undo offer. So:
 * - when an offer appears after a keyed action, focus moves to Undo; screen readers already hear it announced;
 * - when the offer goes from under focus, focus moves to the token's row, or the row now in its place, or
 *   Refresh with no rows left;
 * - on Android, when any other control of a row goes from under focus (Remove, Bring back, a refusal or a
 *   live update), focus moves the same way. The browser keeps its own place in the page;
 * - on Android, when Try again goes from under focus, focus moves to Refresh, which does the same (QM-235).
 *
 * Focus only ever moves to a control already on screen, as the one that had it goes, so no move is left
 * waiting to take focus from what the operator does next. On Android it also rests on the pressed button
 * and Undo staying enabled while the request runs (Button's loading and busy): a disabled view loses
 * focus, and can't be given it.
 *
 * The screen calls `holdFocus` as an action's button is pressed. It gives `focusTarget` to the matching
 * Button's takeFocus, `undoButton` to the Undo button, `onQueueFocusChange` to a FocusWithin around the
 * queue, `hideRing` too, `rowFocus` to one around each row, `tryAgainFocus` to one around each Try again, and
 * `deskTouches` to its root View. A request ends once focus lands in the queue, or at a touch.
 */
export function useUndoFocus({
  undo,
  entries,
  updatingEntryId,
  shown,
}: {
  undo: UndoOffer | null;
  entries: readonly QueueEntryDto[];
  updatingEntryId: string | null;
  /** Whether the desk is on screen, not its loading, error or no-locations message. */
  shown: boolean;
}) {
  const [focusTarget, setFocusTarget] = useState<FocusTarget | null>(null);
  const [undoFocused, setUndoFocused] = useState(false);
  /** Whether a control in the queue has focus, as far as focus events say. A touch may leave it there. */
  const focusInQueue = useRef(false);
  /** Whether the operator last used touch, not a key: read by the handlers, and as state to hide the ring. */
  const lastUsedTouch = useRef(false);
  const [usedTouch, setUsedTouch] = useState(false);
  const setLastUsedTouch = (touch: boolean) => {
    lastUsedTouch.current = touch;
    setUsedTouch(touch);
  };
  const fingerDown = useRef(false);
  const keyed = () => focusInQueue.current && !lastUsedTouch.current;
  /** Whether the action last pressed was keyed, until a touch. */
  const heldInQueue = useRef(false);
  const shownUndo = useRef<UndoOffer | null>(null);
  /** The rows as of the last render, for the place of one that went. */
  const shownRows = useRef<string[]>([]);
  /** The control removed while it had focus, until this render's layout effect: its row, or null for Try again. */
  const lostControl = useRef<{ entryId: string | null } | null>(null);

  /**
   * Whether focus may move once an action is done: never while the operator is typing in a field. On the
   * web that is all (Safari moves no focus on a click, and a shortcut key acts from anywhere). Natively,
   * focus must also have been in the queue when the action was pressed, which on Android means it was
   * keyed: a tap gives a view no focus. As of the press, since a live update may take the row, and the
   * focus on it, away before the answer. So an operator who tabs on to another button before the answer
   * is still brought to Undo, for its 10 seconds.
   */
  const mayMoveFocus = () => !operatorIsTyping() && (Platform.OS === "web" || heldInQueue.current);

  const rowOrRefresh = (entryId: string | null): FocusTarget => (entryId ? { to: "row", entryId } : { to: "refresh" });

  // A row's control or Try again went with focus on it, or the row focus was on its way to went first.
  useLayoutEffect(() => {
    const before = shownRows.current;
    const rows = entries.map((e) => e.id);
    shownRows.current = rows;
    const lost = lostControl.current;
    lostControl.current = null;
    if (!shown) {
      // Nothing here can take focus, and it mustn't when the desk comes back.
      setFocusTarget(null);
      return;
    }
    const missed = focusTarget && "entryId" in focusTarget && !rows.includes(focusTarget.entryId) ? focusTarget.entryId : null;
    if (!missed && !lost) return;
    const from = missed ?? lost?.entryId ?? null;
    const next = rowOrRefresh(from && rowAfterUndo(rows, from, undoAnchor(before, from)));
    // A move already chosen, such as Keep's back to Turn off alerts, stands.
    setFocusTarget((target) => (target && target !== focusTarget ? target : missed ? next : (target ?? next)));
  });

  // Android's Undo can take focus as soon as it shows. Elsewhere it is disabled until the action's refresh
  // is in, and a disabled button refuses focus, so the move waits for that, and asks then whether the
  // operator is typing.
  const undoReady = undo !== null && (Platform.OS === "android" || updatingEntryId !== undo.entryId);
  const readyUndo = useRef<UndoOffer | null>(null);

  // A layout effect: it reads focus as it was when the offer came or went, before the native views change
  // and Android's blur for a removed Undo arrives.
  useLayoutEffect(() => {
    const before = shownUndo.current;
    shownUndo.current = undo;
    const notToUndo = (target: FocusTarget | null) => (target?.to === "undo" ? null : target);
    if (undo) {
      if (!undoReady || readyUndo.current === undo) return;
      readyUndo.current = undo;
      setFocusTarget(mayMoveFocus() ? { to: "undo" } : notToUndo);
      return;
    }
    if (!before) return;
    // The offer went. `undoFocused` is as of this render, before any blur its removal sends. An undo's own
    // bar goes once its refresh is in, so its row is back. A browser may send no blur for a focused button
    // that is disabled, so Undo can still look focused while the operator types elsewhere.
    const undoKeyed = undoFocused && keyed();
    setUndoFocused(false);
    if (undoFocused && Platform.OS === "android") focusInQueue.current = false; // a removed view may send no blur
    if (!undoKeyed || operatorIsTyping()) {
      setFocusTarget(notToUndo);
      return;
    }
    setFocusTarget(rowOrRefresh(rowAfterUndo(entries.map((e) => e.id), before.entryId, before.anchor)));
    // Only a new or ended offer moves focus; the rest is read as of that render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [undo, undoReady]);

  const onQueueFocusChange = (focused: boolean) => {
    focusInQueue.current = focused;
    if (!focused) return;
    fingerDown.current = false; // its end may be lost, if the view touched was removed under it
    setLastUsedTouch(false);
    setFocusTarget(null);
  };

  const fingerUp = (event: GestureResponderEvent) => {
    fingerDown.current = event.nativeEvent.touches.length > 0; // the fingers still down
  };

  const focusWithin = (entryId: string | null) => ({
    onFocusChange: onQueueFocusChange,
    onFocusLost: () => {
      if (Platform.OS !== "android") return;
      if (keyed()) lostControl.current = { entryId };
      focusInQueue.current = false; // a removed view may send no blur
    },
  });

  return {
    focusTarget,
    /**
     * Call this as a control is pressed. A new Undo offer then takes focus if that press was keyed. The
     * result moves focus under the same rule, for a control that goes as it does its work (QM-227). A
     * touch in between cancels both.
     */
    holdFocus() {
      // No finger is down: this press is a key's, on the control with focus, even if the page was touched
      // since. Not on the web, where a tap's click comes after its touchend.
      if (Platform.OS === "android" && !fingerDown.current) setLastUsedTouch(false);
      heldInQueue.current = keyed();
      return (target: FocusTarget) => {
        if (mayMoveFocus()) setFocusTarget(target);
      };
    },
    onQueueFocusChange,
    /** For a FocusWithin around one row, listed or missed, inside the queue's: its focus is the queue's too. */
    rowFocus: (entryId: string) => focusWithin(entryId),
    /**
     * For a FocusWithin around a Try again, the queue's or the locations' (QM-235), or the Set up your clinic in its place. It goes once the load
     * succeeds. Refresh is there by then, and a late Enter meant for Try again does no harm on it.
     */
    tryAgainFocus: focusWithin(null),
    /** For the FocusWithin around the queue: no focus ring after a touch, until a key is used. */
    hideRing: usedTouch,
    /**
     * For the desk's root View. A touch means the operator has left the keyboard. A view that took focus
     * through hasTVPreferredFocus stays focusable in touch mode, so Android keeps its focus and sends no
     * blur when a touch starts. Without this, the ring would stay, and after a tap the expiring offer or the
     * next one would still move focus. Touch events bubble through the React tree, so the root sees them
     * even if Fabric flattens its View. The end of a touch reaches it after the tap's own press: React
     * Native runs responder events first.
     */
    deskTouches: {
      onTouchStart: () => {
        fingerDown.current = true;
        setLastUsedTouch(true);
        heldInQueue.current = false;
        setFocusTarget(null);
      },
      onTouchEnd: fingerUp,
      onTouchCancel: fingerUp,
    },
    undoButton: {
      takeFocus: focusTarget?.to === "undo",
      pressAtOnce: true, // its offer is short
      onFocus: () => setUndoFocused(true),
      onBlur: () => setUndoFocused(false),
    },
  };
}
