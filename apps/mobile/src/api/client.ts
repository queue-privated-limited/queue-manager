import Constants from "expo-constants";
import { Platform } from "react-native";
import { createApiFetch } from "./apiFetch";
import { appVersionHeaders, createUpdateRequiredStore, withAppVersion } from "./appVersion";
import { API_BASE_URL } from "./config";
import { createServerWakeStore, pingServer } from "./serverWake";

/** Read by ServerWakeBanner. */
export const serverWake = createServerWakeStore();

/** Set when the API says this app is too old (QM-116); read by the root layout. */
export const updateRequired = createUpdateRequiredStore();

/**
 * The app's one way to call the API: timeouts, retries for reads, and the slow-server signal
 * (QM-70); the app version on every call from the phone app, and "Update required" on a 426 from
 * any call (QM-116).
 */
export const apiFetch = createApiFetch({
  fetchImpl: withAppVersion((input, init) => fetch(input, init), {
    headers: appVersionHeaders(Platform.OS, Constants.expoConfig?.version),
    // The API never refuses a browser; if a 426 ever reached the web app, it isn't "too old".
    onUpdateRequired: Platform.OS === "web" ? () => undefined : updateRequired.set,
  }),
  onSlowChange: serverWake.set,
});

/** Call once as the app opens. */
export function wakeServer(): void {
  void pingServer(apiFetch, API_BASE_URL);
}
