import { useEffect } from "react";
import { Platform } from "react-native";

export const APP_NAME = "Queue Manager";

/** "Sign In" -> "Sign In · Queue Manager"; empty -> "Queue Manager". */
export function formatDocumentTitle(screenTitle?: string | null): string {
  const title = screenTitle?.trim();
  return title && title !== APP_NAME ? `${title} · ${APP_NAME}` : APP_NAME;
}

/** Sets the browser tab title on web so each route is announced and distinguishable; no-op on native. */
export function useDocumentTitle(screenTitle?: string | null): void {
  useEffect(() => {
    if (Platform.OS !== "web") return;
    // The mobile tsconfig has no DOM lib, so reach the browser document via globalThis.
    const doc = (globalThis as { document?: { title: string } }).document;
    if (doc) doc.title = formatDocumentTitle(screenTitle);
  }, [screenTitle]);
}
