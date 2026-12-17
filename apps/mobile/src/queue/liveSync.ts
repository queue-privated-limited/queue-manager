import { API_FETCH_DEFAULTS, type ApiRequestInit } from "../api/apiFetch";
import { readRefusal } from "../api/qmApi";
import { askAccessLost, isRevocation, type AccessLostOutcome } from "./accessLost";
import { openTextStream } from "./streamReader";

/**
 * Keeps a screen in step with the queues it shows. Plain module (no React, no React Native) so
 * its timing can be tested; `useQueueLiveSync` ties it to a screen.
 *
 * One event stream covers every location given. Three things re-read the screen's data:
 * - a `queue.updated` event on the stream (`"event"`);
 * - the stream connecting, the app coming back to the foreground or the network coming back
 *   (`"resync"`): whatever changed while nothing was listening is picked up at once;
 * - a periodic re-read (`"resync"`): the bound on how stale the screen can get when an event was
 *   missed or the stream is down. Slow while the stream is live, quicker while it is not.
 */

/**
 * - `idle`: nothing to listen to, or not connected yet.
 * - `live`: the event stream is connected.
 * - `polling`: this runtime can't read streams, so the periodic re-read is all there is (not an error).
 * - `reconnecting`: the stream failed or dropped; it is retried, and the periodic re-read continues.
 */
export type QueueLiveSyncStatus = "idle" | "live" | "polling" | "reconnecting";

/**
 * Why the data is re-read.
 * - `event`: the server said these locations' queues changed.
 * - `resync`: nothing said so. This is a catch-up or the periodic check, so it should re-read only
 *   what the stream stands for.
 */
export type LiveRefresh =
  /** `catchUp`: a resync was merged into this event, so it may also show changes nothing announced. */
  | { cause: "event"; locationIds: readonly string[]; catchUp?: true }
  | { cause: "resync" };

export const LIVE_SYNC_DEFAULTS = {
  /** The periodic re-read while the stream is not live. */
  pollIntervalMs: 15_000,
  /** The periodic re-read while the stream is live: only there for an event that never arrived. */
  liveRecheckMs: 60_000,
  /**
   * The server pings every 25 s. A stream quiet for this long, or a connection that has not
   * answered in this long, is treated as broken.
   */
  silenceMs: 45_000,
} as const;

/** Waits after a dropped or unreachable stream, by attempt; later attempts use the last. */
const RECONNECT_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 10_000] as const;
/** The wait after the server refused the stream (4xx): its rate limit window. */
const REFUSED_RETRY_MS = 60_000;
/**
 * The server pings every 25 s, so a stream not heard from for this long when the app comes back
 * has most likely died while the app was away (a phone suspends the app and drops its sockets).
 */
const QUIET_ON_WAKE_MS = 30_000;
/** A connection still unanswered after this long when the app comes back is started again. */
const PENDING_ON_WAKE_MS = 5_000;
/** A stream that lasted this long was healthy, so the next drop starts the waits over. */
const HEALTHY_STREAM_MS = 10_000;
/** The longest one read through `apiFetch` can take: every attempt timing out, and the waits between. */
const SLOWEST_READ_MS =
  API_FETCH_DEFAULTS.readAttempts * (API_FETCH_DEFAULTS.readTimeoutMs + 2 * API_FETCH_DEFAULTS.retryDelayMs);
/**
 * A re-read that has not settled after this long no longer holds up the next one: twice the
 * slowest single read (about two minutes), so a loader that is merely slow against a server
 * waking up is waited for. One that makes several slow reads in a row can still outlast it, and
 * one that hangs always does; the next re-read then runs alongside it, which is why each loader
 * must drop older answers itself.
 */
const REFRESH_STALL_MS = 2 * SLOWEST_READ_MS;
/**
 * How many first connections may go unanswered, on a runtime never seen to stream, before it is
 * taken as unable to stream. One is not enough: a server waking from idle can take about a
 * minute to answer, longer than the silence limit.
 */
const UNANSWERED_BEFORE_GIVING_UP = 2;

/**
 * How long to wait before reconnecting. A network that went away (airplane mode, a tunnel) comes
 * back at any moment, so those retries stay a few seconds apart for as long as it takes; they cost
 * the server nothing while it can't be reached. A refusal is the server's answer, and asking again
 * sooner would not change it.
 */
export function reconnectDelayMs(attempt: number, refused: boolean): number {
  if (refused) return REFUSED_RETRY_MS;
  const index = Math.min(Math.max(attempt, 1), RECONNECT_DELAYS_MS.length) - 1;
  return RECONNECT_DELAYS_MS[index] ?? REFUSED_RETRY_MS;
}

/**
 * Whether to show the "Reconnecting…" banner. Not while the screen already shows that loading
 * failed: that message has the Try again button, and two banners for one outage read as two
 * problems (QM-98).
 */
export function showReconnectingBanner(status: QueueLiveSyncStatus, loadErrorShown: boolean): boolean {
  return status === "reconnecting" && !loadErrorShown;
}

/**
 * A dropped stream only counts as "reconnecting" where streaming works at all. A runtime whose
 * fetch can't read response streams only ever polls, and must not show a reconnecting banner.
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

/** The location a `queue.updated` frame is about; null when the frame does not say. */
export function frameLocationId(frame: string): string | null {
  const data = frame.split("\n").find((line) => line.startsWith("data:"));
  if (!data) return null;
  try {
    const parsed = JSON.parse(data.slice("data:".length)) as { locationId?: unknown } | null;
    return typeof parsed?.locationId === "string" ? parsed.locationId : null;
  } catch {
    return null;
  }
}

/** `GET /queue/stream` for these locations: `locationId` once per location. */
export function streamPath(locationIds: readonly string[]): string {
  return `/queue/stream?${locationIds.map((id) => `locationId=${encodeURIComponent(id)}`).join("&")}`;
}

/**
 * Refreshes asked for while one is running become one: an event outranks a resync, and events add
 * up. An event that absorbed a resync is marked `catchUp`, so the screen can tell its re-read also
 * picks up what changed while nothing was listening (QM-73: no chime for those).
 */
export function mergeRefresh(a: LiveRefresh | null, b: LiveRefresh): LiveRefresh {
  if (!a) return b;
  if (a.cause === "resync") return b.cause === "event" ? { ...b, catchUp: true } : a;
  if (b.cause === "resync") return { ...a, catchUp: true };
  const locationIds = [...new Set([...a.locationIds, ...b.locationIds])];
  return a.catchUp || b.catchUp ? { cause: "event", locationIds, catchUp: true } : { cause: "event", locationIds };
}

export interface LiveSyncOptions {
  /** Authenticated fetch from useAuth: refreshes the session on 401 (QM-60). */
  authFetch: (path: string, init?: ApiRequestInit) => Promise<Response>;
  /** The locations one stream listens to. With none there is no stream and no periodic re-read. */
  locationIds: readonly string[];
  /**
   * Re-read the screen's data, and settle when the read is done. The next re-read waits for
   * that, so they do not normally overlap; but one that takes longer than about two minutes
   * (`REFRESH_STALL_MS`) is no longer waited for. The loader must therefore drop an older
   * answer that arrives after a newer one itself.
   */
  onRefresh: (refresh: LiveRefresh) => void | Promise<void>;
  /**
   * The server says this user may no longer see the location (QM-67: an operator was removed).
   * The caller checks and answers: "stop" ends sync, "retry" (also the answer when there is no
   * caller, or it fails) keeps trying.
   */
  onAccessLost?: () => AccessLostOutcome | Promise<AccessLostOutcome>;
  onStatus: (status: QueueLiveSyncStatus) => void;
  /** Whether this runtime is known to read response streams; corrected once a response shows. */
  streamSupported: boolean;
  pollIntervalMs?: number;
  liveRecheckMs?: number;
  silenceMs?: number;
}

export interface LiveSync {
  start(): void;
  /**
   * Catch up now. `foreground`: the app is in front again. `online`: the network is back, so any
   * connection made before it went is not to be trusted.
   */
  wake(reason: "foreground" | "online"): void;
  stop(): void;
}

type Timer = ReturnType<typeof setTimeout>;

export function createLiveSync(options: LiveSyncOptions): LiveSync {
  const { authFetch, locationIds, onRefresh, onAccessLost, onStatus } = options;
  const pollIntervalMs = options.pollIntervalMs ?? LIVE_SYNC_DEFAULTS.pollIntervalMs;
  const liveRecheckMs = options.liveRecheckMs ?? LIVE_SYNC_DEFAULTS.liveRecheckMs;
  const silenceMs = options.silenceMs ?? LIVE_SYNC_DEFAULTS.silenceMs;
  const hasStream = locationIds.length > 0;

  let stopped = false;
  let status: QueueLiveSyncStatus = "idle";
  let streamSupported = options.streamSupported;
  /** Consecutive failed or short-lived connections. */
  let attempt = 0;
  /** The connection in use. A connection that is no longer this one has been given up. */
  let controller: AbortController | null = null;
  let reconnectTimer: Timer | null = null;
  let recheckTimer: Timer | null = null;
  let silenceTimer: Timer | null = null;
  /** When the connection in use was started. */
  let connectStartedAt = 0;
  /** When the connection in use last delivered anything, pings included. */
  let lastHeardAt = 0;
  /** When the connection in use became live; null while it has not answered, or there is none. */
  let liveSince: number | null = null;
  /**
   * True once a response on this runtime gave a readable stream. Until then, on a runtime not
   * known to stream, a connection that never answers is read as "can't stream" (React Native's
   * own fetch only answers when the response ends), not as a network fault.
   */
  let streamConfirmed = false;
  /** First connections that got no answer, while the runtime is not yet known to stream. */
  let unansweredConnects = 0;
  /** Streaming was given up after unanswered connections; coming back to the app tries once more. */
  let gaveUpUnanswered = false;
  let stallTimer: Timer | null = null;
  let refreshing = false;
  let queued: LiveRefresh | null = null;

  const clear = (timer: Timer | null) => {
    if (timer) clearTimeout(timer);
    return null;
  };

  /** The periodic re-read. Restarted by every refresh, so it only runs when nothing else did. */
  function scheduleRecheck() {
    recheckTimer = clear(recheckTimer);
    if (stopped || !hasStream) return;
    recheckTimer = setTimeout(() => refresh({ cause: "resync" }), status === "live" ? liveRecheckMs : pollIntervalMs);
  }

  function report(next: QueueLiveSyncStatus) {
    if (stopped) return;
    const resolved = resolveLiveSyncStatus(next, streamSupported);
    if (resolved === status) return;
    status = resolved;
    onStatus(resolved);
    // The re-read interval depends on whether the stream is live.
    if (!refreshing) scheduleRecheck();
  }

  function refresh(request: LiveRefresh) {
    if (stopped) return;
    if (refreshing) {
      queued = mergeRefresh(queued, request);
      return;
    }
    refreshing = true;
    recheckTimer = clear(recheckTimer);
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(stall);
      if (stallTimer === stall) stallTimer = null;
      if (stopped) return;
      refreshing = false;
      const next = queued;
      queued = null;
      if (next) refresh(next);
      else scheduleRecheck();
    };
    // A loader that never settles must not end the periodic re-read for good.
    const stall = setTimeout(done, REFRESH_STALL_MS);
    stallTimer = stall;
    // The screen's loader shows its own failures; whether it worked or not, the next one may run.
    Promise.resolve()
      .then(() => onRefresh(request))
      .then(done, done);
  }

  /**
   * Gives up the connection in use and tries again later. `refused`: the server answered no.
   * `shown` is the state meanwhile: a refusal that means "nothing to listen to" is not an outage.
   */
  function retryLater(refused: boolean, shown: QueueLiveSyncStatus = "reconnecting") {
    silenceTimer = clear(silenceTimer);
    reconnectTimer = clear(reconnectTimer);
    controller = null;
    // A stream that had been up a while starts the waits over, however it ended. One that drops
    // straight after connecting keeps backing off like a failure.
    if (liveSince !== null && Date.now() - liveSince >= HEALTHY_STREAM_MS) attempt = 0;
    liveSince = null;
    if (stopped) return;
    report(shown);
    attempt += 1;
    reconnectTimer = setTimeout(() => void connect(), reconnectDelayMs(attempt, refused));
  }

  /**
   * Gives up `own` and reconnects if nothing arrives from it for too long: a connection that
   * never answers, and a dead one that stays open, look like this and never fail by themselves.
   */
  function watchSilence(own: AbortController) {
    silenceTimer = clear(silenceTimer);
    silenceTimer = setTimeout(() => {
      if (stopped || controller !== own) return;
      own.abort();
      const neverAnswered = liveSince === null && !streamConfirmed && !options.streamSupported;
      if (neverAnswered) unansweredConnects += 1;
      if (neverAnswered && unansweredConnects >= UNANSWERED_BEFORE_GIVING_UP) {
        // No answer at all, more than once, on a runtime never seen to stream: opening another
        // would only be abandoned the same way, so the periodic re-read carries on alone.
        controller = null;
        streamSupported = false;
        gaveUpUnanswered = true;
        report("polling");
        return;
      }
      retryLater(false);
    }, silenceMs);
  }

  // The server refused this location. If the caller confirms it is gone, retrying would only
  // repeat the refusal; otherwise this is a refusal like any other.
  async function handleLostAccess(own: AbortController) {
    if (stopped || controller !== own) return;
    silenceTimer = clear(silenceTimer);
    own.abort();
    const outcome = await askAccessLost(onAccessLost);
    if (stopped || controller !== own) return;
    if (outcome === "stop") {
      report("idle");
      stop();
      return;
    }
    retryLater(true);
  }

  async function connect() {
    reconnectTimer = clear(reconnectTimer);
    controller?.abort();
    liveSince = null;
    gaveUpUnanswered = false;
    if (stopped) return;
    const own = new AbortController();
    controller = own;
    connectStartedAt = Date.now();
    /** False once this connection was replaced, given up or the sync stopped. */
    const current = () => !stopped && controller === own;
    // From the start: the request has no deadline of its own, so one that never answers
    // (a network switch, a captive portal) would otherwise wait for ever.
    watchSilence(own);

    try {
      const res = await authFetch(streamPath(locationIds), {
        headers: { Accept: "text/event-stream" },
        signal: own.signal,
        // A stream has no response deadline (QM-70): a runtime that can't read streams only
        // answers once the stream ends, so a timeout would cut it and retry. Closed via `signal`.
        timeoutMs: null,
      });
      if (!current()) return;

      // QM-130: the desk hears of a location it lost as an unknown one (404), so a screen that can
      // check (`onAccessLost`) is asked about that too. Without one, a 404 stays "nothing to listen to".
      const mayBeLost = res.status === 403 || (res.status === 404 && onAccessLost !== undefined);
      if (mayBeLost && isRevocation(res.status, (await readRefusal(res)).code)) {
        await handleLostAccess(own);
        return;
      }
      if (!res.ok) {
        own.abort();
        // 404: none of the locations exists any more, so there is nothing to listen to and
        // nothing is broken. Other 4xx are the server's answer too. 5xx is a server that is
        // starting or down, like a network failure.
        if (res.status === 404) retryLater(true, "idle");
        else retryLater(res.status < 500);
        return;
      }

      const stream = openTextStream(res);
      if (!stream) {
        // No readable body: this runtime can't stream. The periodic re-read carries on alone.
        own.abort();
        silenceTimer = clear(silenceTimer);
        controller = null;
        streamSupported = false;
        report("polling");
        return;
      }

      streamSupported = true;
      streamConfirmed = true;
      liveSince = lastHeardAt = Date.now();
      report("live");
      // Whatever changed while no stream was listening.
      refresh({ cause: "resync" });
      watchSilence(own);

      let buffer = "";
      for (;;) {
        const chunk = await stream.read();
        if (!current()) return;
        if (chunk === null) break;
        lastHeardAt = Date.now();
        watchSilence(own);
        buffer += chunk;
        const frames = buffer.split("\n\n");
        buffer = frames.pop() ?? "";
        for (const frame of frames) {
          const action = streamFrameAction(frame);
          if (action === "refresh") {
            const locationId = frameLocationId(frame);
            refresh({ cause: "event", locationIds: locationId ? [locationId] : [] });
          }
          if (action === "accessLost") {
            await handleLostAccess(own);
            return;
          }
        }
      }

      // The server or something in between closed it.
      retryLater(false);
    } catch {
      // Network failure, or the stream broke. A connection given up on purpose is not retried.
      if (current()) retryLater(false);
    }
  }

  function stop() {
    stopped = true;
    reconnectTimer = clear(reconnectTimer);
    recheckTimer = clear(recheckTimer);
    silenceTimer = clear(silenceTimer);
    stallTimer = clear(stallTimer);
    controller?.abort();
    controller = null;
  }

  return {
    start() {
      if (stopped || !hasStream) return;
      scheduleRecheck();
      void connect();
    },
    wake(reason) {
      if (stopped) return;
      refresh({ cause: "resync" });
      if (!hasStream) return;
      // A stream that then connects re-reads once more, on purpose: what changed between this
      // read and the new stream listening would otherwise be missed.
      const now = Date.now();
      // Reconnect now when the stream is waiting to be retried, when the network just came back
      // (a connection from before may be dead without showing it), when a live stream has gone
      // quiet, and when a connection has been waiting for an answer. A stream heard from a
      // moment ago is left alone when the app merely returns to the front.
      const waiting = reconnectTimer !== null;
      const quiet = liveSince !== null && now - lastHeardAt > QUIET_ON_WAKE_MS;
      const unanswered = controller !== null && liveSince === null && now - connectStartedAt > PENDING_ON_WAKE_MS;
      // After giving up on a runtime that never answered, each return to the app tries once more.
      if (waiting || reason === "online" || quiet || unanswered || gaveUpUnanswered) {
        attempt = 0;
        void connect();
      }
    },
    stop,
  };
}

/** The same locations in the same order give the same key, so a new array of the same ids changes nothing. */
export function locationSetKey(locationIds: readonly string[]): string {
  return JSON.stringify(locationIds);
}

/** Where the app learns it is in front again and that the network is back. Each returns its remover. */
export interface LiveSyncSignals {
  onForeground(listener: () => void): () => void;
  onNetworkBack(listener: () => void): () => void;
}

/**
 * Starts a live sync and wakes it on those signals. Returns the function that ends all of it:
 * the stream, the timers and both listeners.
 */
export function runLiveSync(options: LiveSyncOptions, signals: LiveSyncSignals): () => void {
  const sync = createLiveSync(options);
  sync.start();
  const removeForeground = signals.onForeground(() => sync.wake("foreground"));
  const removeNetworkBack = signals.onNetworkBack(() => sync.wake("online"));
  return () => {
    sync.stop();
    removeForeground();
    removeNetworkBack();
  };
}
