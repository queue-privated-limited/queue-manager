import { useEffect, useRef, useState } from "react";
import { AppState, Platform, type AppStateStatus } from "react-native";
import type { ApiRequestInit } from "../api/apiFetch";
import { askAccessLost, isRevocation, readErrorCode, type AccessLostOutcome } from "./accessLost";
import { openTextStream } from "./streamReader";

interface UseQueueLiveSyncOptions {
  enabled: boolean;
  /** Authenticated fetch from useAuth: refreshes the session on 401 (QM-60). */
  authFetch: (path: string, init?: ApiRequestInit) => Promise<Response>;
  locationId: string | null | undefined;
  onRefresh: () => void | Promise<void>;
  /**
   * The server says this user may no longer see the location (QM-67: an operator was removed).
   * The caller checks and answers: "stop" ends sync for this location, "retry" (also the answer
   * when there is no caller, or it fails) keeps trying with the usual backoff.
   */
  onAccessLost?: () => AccessLostOutcome | Promise<AccessLostOutcome>;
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

/** What one event-stream frame asks of the client. */
export function streamFrameAction(frame: string): "refresh" | "accessLost" | null {
  if (frame.includes("event: access.revoked")) return "accessLost";
  if (frame.includes("event: queue.updated")) return "refresh";
  return null;
}

/**
 * Subscribes to `GET /api/v1/queue/stream?locationId=...` via authenticated
 * fetch streaming when `ReadableStream` is supported, falling back to bounded
 * polling + AppState foreground refresh on disconnect or unsupported runtimes.
 */
export function useQueueLiveSync({
  enabled,
  authFetch,
  locationId,
  onRefresh,
  onAccessLost,
  pollIntervalMs = 15_000,
}: UseQueueLiveSyncOptions): QueueLiveSyncStatus {
  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;
  const onAccessLostRef = useRef(onAccessLost);
  onAccessLostRef.current = onAccessLost;
  const [status, setStatus] = useState<QueueLiveSyncStatus>("idle");

  useEffect(() => {
    // Reset on every (re)subscription so a previous location's state never lingers.
    setStatus("idle");
    if (!enabled || !locationId) return;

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

    const retryLater = () => {
      report("reconnecting");
      attempt = Math.min(attempt + 1, 4);
      schedulePoll(Math.min(pollIntervalMs * attempt, MAX_BACKOFF_MS));
    };

    // The server refused this location. If the caller confirms it is gone, retrying would only
    // repeat the refusal; otherwise this is a failure like any other.
    const handleLostAccess = async () => {
      if (cancelled) return;
      clearPoll();
      controller?.abort();
      const outcome = await askAccessLost(onAccessLostRef.current);
      if (cancelled) return;
      if (outcome === "stop") {
        cancelled = true;
        setStatus("idle");
        return;
      }
      retryLater();
    };

    async function connect() {
      if (cancelled) return;
      controller?.abort();
      controller = new AbortController();

      try {
        const res = await authFetch(
          `/queue/stream?locationId=${encodeURIComponent(locationId!)}`,
          {
            headers: {
              Accept: "text/event-stream",
            },
            signal: controller.signal,
            // A stream has no response deadline (QM-70): native fetch only resolves once the
            // stream ends, so a timeout would cut it and retry. This hook closes it via `signal`.
            timeoutMs: null,
          },
        );

        if (res.status === 403 && isRevocation(res.status, await readErrorCode(res))) {
          await handleLostAccess();
          return;
        }

        const stream = res.ok ? openTextStream(res) : null;
        if (!stream) {
          controller.abort();
          if (res.ok) streamSupported = false;
          if (!res.ok) {
            retryLater();
            return;
          }
          report("polling");
          attempt = Math.min(attempt + 1, 4);
          schedulePoll(Math.min(pollIntervalMs * attempt, MAX_BACKOFF_MS));
          return;
        }

        attempt = 0;
        streamSupported = true;
        report("live");
        let buffer = "";

        while (!cancelled) {
          const chunk = await stream.read();
          if (chunk === null) break;
          buffer += chunk;
          const frames = buffer.split("\n\n");
          buffer = frames.pop() ?? "";
          for (const frame of frames) {
            const action = streamFrameAction(frame);
            if (action === "refresh") void onRefreshRef.current();
            if (action === "accessLost") {
              await handleLostAccess();
              return;
            }
          }
        }

        if (!cancelled) {
          report("reconnecting");
          schedulePoll(pollIntervalMs);
        }
      } catch {
        if (!cancelled) retryLater();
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
  }, [enabled, authFetch, locationId, pollIntervalMs]);

  return status;
}
