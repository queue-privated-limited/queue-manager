import { createApiFetch } from "./apiFetch";
import { API_BASE_URL } from "./config";
import { createServerWakeStore, pingServer } from "./serverWake";

/** Read by ServerWakeBanner. */
export const serverWake = createServerWakeStore();

/** The app's one way to call the API: timeouts, retries for reads, and the slow-server signal (QM-70). */
export const apiFetch = createApiFetch({
  fetchImpl: (input, init) => fetch(input, init),
  onSlowChange: serverWake.set,
});

/** Call once as the app opens. */
export function wakeServer(): void {
  void pingServer(apiFetch, API_BASE_URL);
}
