import { useCallback, useEffect, useState } from "react";
import { Platform, Vibration } from "react-native";
import * as SecureStore from "expo-secure-store";
import { formatDocumentTitle } from "../ui/useDocumentTitle";
import { browserStorage } from "./chime";
import {
  browserAlertState,
  CALLED_SIGNALS_KEY,
  calledTitle,
  createCalledSignaller,
  requestBrowserAlerts,
  showBrowserAlert,
  VIBRATION_PATTERN,
  type BrowserAlertState,
  type CalledSignaller,
  type CalledTicket,
  type NotificationApi,
  type SignalStore,
} from "./calledSignal";

const isWeb = Platform.OS === "web";

/** The browser's globals; the mobile tsconfig has no DOM lib, so they're reached via globalThis. */
const browser = () =>
  globalThis as {
    Notification?: NotificationApi;
    navigator?: { userAgent?: string; vibrate?: (pattern: number[]) => boolean };
    document?: { title: string };
  };

/** localStorage on the web, so a reload or a new tab knows the call was signalled; keystore on a phone. */
const store: SignalStore = isWeb
  ? {
      get: async () => browserStorage()?.getItem(CALLED_SIGNALS_KEY) ?? null,
      set: async (value) => browserStorage()?.setItem(CALLED_SIGNALS_KEY, value),
    }
  : {
      get: () => SecureStore.getItemAsync(CALLED_SIGNALS_KEY),
      set: (value) => SecureStore.setItemAsync(CALLED_SIGNALS_KEY, value),
    };

/** Module level, like the stored keys: one signaller however often the queue view remounts. */
let signaller: CalledSignaller | null = null;
function getSignaller(): CalledSignaller {
  signaller ??= createCalledSignaller(store, {
    vibrate() {
      if (!isWeb) Vibration.vibrate(VIBRATION_PATTERN);
      // Android Chrome; other browsers have no vibrate, or ignore it without a recent tap.
      else browser().navigator?.vibrate?.(VIBRATION_PATTERN);
    },
    notify(ticket) {
      if (isWeb) showBrowserAlert(browser().Notification, ticket);
    },
  }, (error) => {
    console.warn("[called-signal] couldn't save signalled calls; a reopened app may signal again", error);
  });
  return signaller;
}

/**
 * QM-68: signals each call of the visitor's tickets once (see calledSignal), and on the web titles
 * the tab "Your turn: token N" while they're being called. Returns the browser notification state
 * and the visitor's way to allow them; permission is only asked from their tap, never on load.
 */
export function useCalledSignal(tickets: readonly CalledTicket[], loaded: boolean) {
  useEffect(() => {
    if (loaded) void getSignaller().check(tickets);
  }, [tickets, loaded]);

  const title = calledTitle(tickets);
  useEffect(() => {
    const doc = isWeb ? browser().document : undefined;
    if (!doc || !title) return;
    const before = doc.title;
    doc.title = formatDocumentTitle(title);
    return () => {
      doc.title = before;
    };
  }, [title]);

  const [alertState, setAlertState] = useState<BrowserAlertState>(() =>
    isWeb ? browserAlertState(browser().Notification, browser().navigator?.userAgent) : "unsupported",
  );
  const askForAlerts = useCallback(async () => {
    const api = browser().Notification;
    if (api) setAlertState(await requestBrowserAlerts(api));
  }, []);

  return { alertState, askForAlerts };
}
