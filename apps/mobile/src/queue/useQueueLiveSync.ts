import { useEffect, useRef, useState } from "react";
import { AppState, Platform, type AppStateStatus } from "react-native";
import type { ApiRequestInit } from "../api/apiFetch";
import type { AccessLostOutcome } from "./accessLost";
import { createLiveSync, type LiveRefresh, type QueueLiveSyncStatus } from "./liveSync";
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
  const locationIdsRef = useRef(locationIds);
  locationIdsRef.current = locationIds;
  const [status, setStatus] = useState<QueueLiveSyncStatus>("idle");

  // The set of locations, not the array's identity, decides when the stream is reopened.
  const locationKey = JSON.stringify(locationIds);

  useEffect(() => {
    // Reset on every (re)subscription so a previous set's state never lingers.
    setStatus("idle");
    if (!enabled) return;

    const sync = createLiveSync({
      authFetch,
      locationIds: [...locationIdsRef.current],
      onRefresh: (refresh) => onRefreshRef.current(refresh),
      onAccessLost: () => onAccessLostRef.current?.() ?? "retry",
      onStatus: setStatus,
      // Web fetch exposes readable streams; corrected once a response shows otherwise.
      streamSupported: Platform.OS === "web",
      pollIntervalMs,
    });
    sync.start();

    const appState = AppState.addEventListener("change", (nextState: AppStateStatus) => {
      if (nextState === "active") sync.wake("foreground");
    });
    const removeNetworkListener = onNetworkBack(() => sync.wake("online"));

    return () => {
      sync.stop();
      appState.remove();
      removeNetworkListener();
    };
  }, [enabled, authFetch, locationKey, pollIntervalMs]);

  return status;
}
