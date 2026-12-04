import { useEffect, useRef } from "react";
import { AppState, type AppStateStatus } from "react-native";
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
}: UseQueueLiveSyncOptions): void {
  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;

  useEffect(() => {
    if (!enabled || !accessToken || !locationId) return;

    let cancelled = false;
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
          attempt = Math.min(attempt + 1, 4);
          const backoff = Math.min(pollIntervalMs * attempt, MAX_BACKOFF_MS);
          schedulePoll(backoff);
          return;
        }

        attempt = 0;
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
          schedulePoll(pollIntervalMs);
        }
      } catch {
        if (!cancelled) {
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
}
