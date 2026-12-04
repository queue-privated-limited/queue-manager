import { useEffect, useRef, useState } from "react";
import { AppState, Platform, type AppStateStatus } from "react-native";
import { API_BASE_URL } from "../auth/AuthContext";

interface UseQueueLiveSyncOptions {
  enabled: boolean;
  accessToken: string | null | undefined;
  locationId: string | null | undefined;
  onRefresh: () => void | Promise<void>;
  pollIntervalMs?: number;
}

const MAX_BACKOFF_MS = 60_000;

/**
 * - `idle`: sync disabled (no session or location).
 * - `live`: the event stream is connected.
 * - `polling`: this runtime can't read streams, so the hook polls steadily (not an error).
 * - `reconnecting`: the stream failed or dropped; polling with backoff until it reconnects.
 */
export type QueueLiveSyncStatus = "idle" | "live" | "polling" | "reconnecting";

/**
 * A dropped stream only counts as "reconnecting" where streaming works at all.
 * React Native's native fetch can't read response streams, so it only ever polls,
 * and its failures must not show a reconnecting banner.
 */
export function resolveLiveSyncStatus(
  next: QueueLiveSyncStatus,
  streamSupported: boolean,
): QueueLiveSyncStatus {
  return next === "reconnecting" && !streamSupported ? "polling" : next;
}

/**
 * Subscribes to `GET /api/v1/queue/stream?locationId=...` via authenticated
 * fetch streaming when `ReadableStream` is supported, falling back to bounded
 * polling + AppState foreground refresh on disconnect or unsupported runtimes.
 */
export function useQueueLiveSync({
  enabled,
  accessToken,
  locationId,
  onRefresh,
  pollIntervalMs = 15_000,
}: UseQueueLiveSyncOptions): QueueLiveSyncStatus {
  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;
  const [status, setStatus] = useState<QueueLiveSyncStatus>("idle");

  useEffect(() => {
    // Reset on every (re)subscription so a previous location's state never lingers.
    setStatus("idle");
    if (!enabled || !accessToken || !locationId) return;

    let cancelled = false;
    // Web fetch exposes readable streams; native fetch doesn't. Corrected below once a response shows.
    let streamSupported = Platform.OS === "web";
    const report = (next: QueueLiveSyncStatus) => {
      if (!cancelled) setStatus(resolveLiveSyncStatus(next, streamSupported));
    };
    let pollTimer: ReturnType<typeof setTimeout> | null = null;
    let controller: AbortController | null = null;
    let attempt = 0;

    const clearPoll = () => {
      if (pollTimer) {
        clearTimeout(pollTimer);
        pollTimer = null;
      }
    };

    const schedulePoll = (delayMs: number) => {
      clearPoll();
      if (cancelled) return;
      pollTimer = setTimeout(() => {
        if (cancelled) return;
        void Promise.resolve(onRefreshRef.current()).finally(() => {
          if (!cancelled) {
            void connect();
          }
        });
      }, delayMs);
    };

    async function connect() {
      if (cancelled) return;
      controller?.abort();
      controller = new AbortController();

      try {
        const res = await fetch(
          `${API_BASE_URL}/queue/stream?locationId=${encodeURIComponent(locationId!)}`,
          {
            headers: {
              Accept: "text/event-stream",
              Authorization: `Bearer ${accessToken}`,
            },
            signal: controller.signal,
          },
        );

        if (!res.ok || !res.body || typeof res.body.getReader !== "function") {
          controller.abort();
          if (res.ok) streamSupported = false;
          report(res.ok ? "polling" : "reconnecting");
          attempt = Math.min(attempt + 1, 4);
          const backoff = Math.min(pollIntervalMs * attempt, MAX_BACKOFF_MS);
          schedulePoll(backoff);
          return;
        }

        attempt = 0;
        streamSupported = true;
        report("live");
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        while (!cancelled) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split("\n\n");
          buffer = frames.pop() ?? "";
          for (const frame of frames) {
            if (frame.includes("event: queue.updated")) {
              void onRefreshRef.current();
            }
          }
        }

        if (!cancelled) {
          report("reconnecting");
          schedulePoll(pollIntervalMs);
        }
      } catch {
        if (!cancelled) {
          report("reconnecting");
          attempt = Math.min(attempt + 1, 4);
          const backoff = Math.min(pollIntervalMs * attempt, MAX_BACKOFF_MS);
          schedulePoll(backoff);
        }
      }
    }

    void connect();

    const sub = AppState.addEventListener("change", (nextState: AppStateStatus) => {
      if (nextState === "active" && !cancelled) {
        void onRefreshRef.current();
      }
    });

    return () => {
      cancelled = true;
      clearPoll();
      controller?.abort();
      sub.remove();
    };
  }, [enabled, accessToken, locationId, pollIntervalMs]);

  return status;
}
