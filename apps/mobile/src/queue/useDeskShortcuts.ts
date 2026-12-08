import { useEffect, useRef } from "react";
import { Platform } from "react-native";
import { shortcutFor, type DeskShortcut, type KeyLike } from "./deskShortcuts";
import type { Chime } from "./chime";

type KeyEvent = KeyLike & { preventDefault(): void };
type EventTarget = {
  addEventListener(type: string, listener: (e: KeyEvent) => void, capture?: boolean): void;
  removeEventListener(type: string, listener: (e: KeyEvent) => void, capture?: boolean): void;
};

/** The browser document; the mobile tsconfig has no DOM lib, so it is reached via globalThis. */
function browserDocument(): EventTarget | undefined {
  return Platform.OS === "web" ? (globalThis as { document?: EventTarget }).document : undefined;
}

/**
 * Desk keyboard shortcuts (QM-73), web only. `onShortcut` returns true when it acted, and only
 * then is the key's default stopped, so an Esc with nothing to close still reaches the browser.
 * While `enabled` is false (the operator turned shortcuts off), only Esc is passed on.
 */
export function useDeskShortcuts(enabled: boolean, onShortcut: (shortcut: DeskShortcut, target: unknown) => boolean): void {
  // The handler changes every render; the listener stays and reads the latest one.
  const handler = useRef(onShortcut);
  handler.current = onShortcut;
  const on = useRef(enabled);
  on.current = enabled;

  useEffect(() => {
    const doc = browserDocument();
    if (!doc) return;
    const listener = (e: KeyEvent) => {
      const shortcut = shortcutFor(e);
      if (!shortcut || (!on.current && shortcut !== "escape")) return;
      if (handler.current(shortcut, e.target)) e.preventDefault();
    };
    doc.addEventListener("keydown", listener);
    return () => doc.removeEventListener("keydown", listener);
  }, []);
}

/** Lets the chime play: browsers allow audio only after a click or key press on the page. Closes it on unmount. */
export function useChimeUnlock(chime: Chime | null): void {
  useEffect(() => {
    const doc = browserDocument();
    if (!doc || !chime) return;
    // Every press, not just the first: a browser can suspend audio again, e.g. after sleep.
    const unlock = () => chime.unlock();
    doc.addEventListener("pointerdown", unlock, true);
    doc.addEventListener("keydown", unlock, true);
    return () => {
      doc.removeEventListener("pointerdown", unlock, true);
      doc.removeEventListener("keydown", unlock, true);
      // The desk unmounts on every tab switch; browsers cap how many audio contexts a page may hold.
      chime.close();
    };
  }, [chime]);
}
