/**
 * fetch for every call the app makes to the API (QM-70). Plain fetch waits forever, so the first
 * request after the server has gone idle looked like a frozen spinner. This adds:
 *
 * - a limit on how long to wait for a response;
 * - retries for reads, which are safe to repeat. Writes are sent once: repeating one could act twice;
 * - a "slow" signal while any request has been waiting a while, which drives the
 *   "Waking up the server" banner.
 *
 * Plain module (no React Native imports) so it can be unit-tested.
 */

export type ApiRequestInit = RequestInit & {
  /** How long to wait for a response instead of the default. `null` never gives up. */
  timeoutMs?: number | null;
};

export type ApiFetch = (input: string, init?: ApiRequestInit) => Promise<Response>;

/** The server didn't start answering in time. */
export class RequestTimeoutError extends Error {
  constructor() {
    super("The server took too long to respond");
    this.name = "RequestTimeoutError";
  }
}

/**
 * A free-tier cold start takes up to about a minute. Three 20s read attempts cover it; a write
 * gets one 45s attempt, and by then the launch ping has usually woken the server.
 */
export const API_FETCH_DEFAULTS = {
  readTimeoutMs: 20_000,
  writeTimeoutMs: 45_000,
  readAttempts: 3,
  /** Wait before the second attempt; the third waits twice as long. */
  retryDelayMs: 1_000,
  /** A request still waiting after this long counts as slow. */
  slowAfterMs: 4_000,
} as const;

/** Answers that mean "the server isn't up yet", not "the request was wrong". */
const RETRY_STATUSES = new Set([502, 503, 504]);

export interface ApiFetchOptions {
  fetchImpl: (input: string, init?: RequestInit) => Promise<Response>;
  /** Called with true when a request turns slow, and false once no slow request is left. */
  onSlowChange?: (slow: boolean) => void;
  readTimeoutMs?: number;
  writeTimeoutMs?: number;
  readAttempts?: number;
  retryDelayMs?: number;
  slowAfterMs?: number;
}

export function createApiFetch({ fetchImpl, onSlowChange, ...overrides }: ApiFetchOptions): ApiFetch {
  const { readTimeoutMs, writeTimeoutMs, readAttempts, retryDelayMs, slowAfterMs } = {
    ...API_FETCH_DEFAULTS,
    ...overrides,
  };
  let slowRequests = 0;

  /** Counts the request as slow if it's still running after slowAfterMs. Returns "finished". */
  function watchSlow(): () => void {
    let counted = false;
    const timer = setTimeout(() => {
      counted = true;
      slowRequests += 1;
      if (slowRequests === 1) onSlowChange?.(true);
    }, slowAfterMs);
    return () => {
      clearTimeout(timer);
      if (!counted) return;
      slowRequests -= 1;
      if (slowRequests === 0) onSlowChange?.(false);
    };
  }

  async function attempt(input: string, request: RequestInit, timeoutMs: number | null): Promise<Response> {
    const controller = new AbortController();
    const caller = request.signal;
    // Stays attached after the response arrives, so the caller can still close a stream.
    if (caller?.aborted) controller.abort();
    else caller?.addEventListener("abort", () => controller.abort(), { once: true });

    let timedOut = false;
    const timer =
      timeoutMs === null
        ? undefined
        : setTimeout(() => {
            timedOut = true;
            controller.abort();
          }, timeoutMs);
    try {
      return await fetchImpl(input, { ...request, signal: controller.signal });
    } catch (err) {
      throw timedOut ? new RequestTimeoutError() : err;
    } finally {
      // Only the wait for a response is timed. The body may be a stream that stays open.
      clearTimeout(timer);
    }
  }

  return async function apiFetch(input, init = {}) {
    const { timeoutMs: override, ...request } = init;
    const method = (request.method ?? "GET").toUpperCase();
    const isRead = method === "GET" || method === "HEAD";
    const timeoutMs = override === undefined ? (isRead ? readTimeoutMs : writeTimeoutMs) : override;
    const attempts = isRead ? readAttempts : 1;
    // A request that never gives up could hold the banner up forever, so it isn't watched.
    const finished = timeoutMs === null ? undefined : watchSlow();

    try {
      for (let n = 1; ; n++) {
        const last = n >= attempts;
        try {
          const res = await attempt(input, request, timeoutMs);
          if (last || !RETRY_STATUSES.has(res.status)) return res;
        } catch (err) {
          if (last || request.signal?.aborted) throw err;
        }
        await new Promise<void>((resolve) => setTimeout(resolve, retryDelayMs * n));
      }
    } finally {
      finished?.();
    }
  };
}
