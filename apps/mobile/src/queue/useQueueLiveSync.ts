import { useEffect, useRef, useState } from "react";
import { AppState, Platform, type AppStateStatus } from "react-native";
import type { ApiRequestInit } from "../api/apiFetch";
import { accessLostCheck, type AccessLostOutcome } from "./accessLost";
import { locationSetKey, runLiveSync, type LiveRefresh, type QueueLiveSyncStatus } from "./liveSync";
import { onNetworkBack } from "./networkBack";

export type { LiveRefresh, QueueLiveSyncStatus } from "./liveSync";

interface UseQueueLiveSyncOptions {
  enabled: boolean;
  /** Authenticated fetch from useAuth: refreshes the session on 401 (QM-60). */
  authFetch: (path: string, init?: ApiRequestInit) => Promise<Response>;
  /**
   * The locations to listen to, in a stable order. With none, nothing is listened to, but coming
   * back to the foreground or online still re-reads.
   */
  locationIds: readonly string[];
  /** Re-read the screen's data; see `LiveRefresh` for what each cause should re-read. */
  onRefresh: (refresh: LiveRefresh) => void | Promise<void>;
  /**
   * The server says this user may no longer see the location (QM-67: an operator was removed).
   * The caller checks and answers: "stop" ends sync for this location, "retry" (also the answer
   * when there is no caller, or it fails) keeps trying.
   */
  onAccessLost?: () => AccessLostOutcome | Promise<AccessLostOutcome>;
  pollIntervalMs?: number;
}

/**
 * Keeps a screen in step with `GET /api/v1/queue/stream` for its locations (see `liveSync`), and
 * catches up whenever the app returns to the foreground or the network comes back.
 */
export function useQueueLiveSync({
  enabled,
  authFetch,
  locationIds,
  onRefresh,
  onAccessLost,
  pollIntervalMs,
}: UseQueueLiveSyncOptions): QueueLiveSyncStatus {
  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;
  const onAccessLostRef = useRef(onAccessLost);
  onAccessLostRef.current = onAccessLost;
  // Only a screen that can check (the desk) is asked about a refusal; a visitor's has no check.
  const screenChecksAccess = onAccessLost !== undefined;
  const locationIdsRef = useRef(locationIds);
  locationIdsRef.current = locationIds;
  const [status, setStatus] = useState<QueueLiveSyncStatus>("idle");

  // The set of locations, not the array's identity, decides when the stream is reopened.
  const locationKey = locationSetKey(locationIds);

  useEffect(() => {
    // Reset on every (re)subscription so a previous set's state never lingers.
    setStatus("idle");
    if (!enabled) return;

    return runLiveSync(
      {
        authFetch,
        locationIds: [...locationIdsRef.current],
        onRefresh: (refresh) => onRefreshRef.current(refresh),
        onAccessLost: accessLostCheck(screenChecksAccess, () => onAccessLostRef.current),
        onStatus: setStatus,
        // Browsers stream. Native does too with Expo's fetch, the global one in SDK 58, which
        // answers on the response headers. The first response confirms it; a runtime that never
        // answers is left to the periodic re-read.
        streamSupported: Platform.OS === "web",
        pollIntervalMs,
      },
      {
        onForeground: (listener) => {
          const subscription = AppState.addEventListener("change", (next: AppStateStatus) => {
            if (next === "active") listener();
          });
          return () => subscription.remove();
        },
        onNetworkBack,
      },
    );
  }, [enabled, authFetch, locationKey, pollIntervalMs, screenChecksAccess]);

  return status;
}
