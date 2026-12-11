import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createLiveSync,
  frameLocationId,
  locationSetKey,
  mergeRefresh,
  reconnectDelayMs,
  resolveLiveSyncStatus,
  showReconnectingBanner,
  runLiveSync,
  streamFrameAction,
  streamPath,
  type LiveRefresh,
  type LiveSyncOptions,
  type QueueLiveSyncStatus,
} from "./liveSync";

type RefreshCause = LiveRefresh["cause"];

describe("reconnectDelayMs", () => {
  // Found with QM-90/91: after airplane mode ended, "called" took 68 s to show, because each
  // failed attempt pushed the next one further out, up to a minute.
  it("keeps trying a dropped or unreachable stream every few seconds, however long it has been down", () => {
    expect(reconnectDelayMs(1, false)).toBe(1_000);
    expect(reconnectDelayMs(2, false)).toBe(2_000);
    for (const attempt of [3, 4, 5, 20, 500]) {
      expect(reconnectDelayMs(attempt, false)).toBeLessThanOrEqual(10_000);
    }
  });

  it("waits a minute after the server refused the stream, which trying sooner would not change", () => {
    expect(reconnectDelayMs(1, true)).toBe(60_000);
    expect(reconnectDelayMs(9, true)).toBe(60_000);
  });
});

describe("showReconnectingBanner (QM-98)", () => {
  it("shows the banner while the stream reconnects", () => {
    expect(showReconnectingBanner("reconnecting", false)).toBe(true);
  });

  it("leaves it out while the screen already says loading failed, so one outage shows one message", () => {
    expect(showReconnectingBanner("reconnecting", true)).toBe(false);
  });

  it("never shows it in the other states", () => {
    for (const status of ["idle", "live", "polling"] as const) {
      expect(showReconnectingBanner(status, false)).toBe(false);
    }
  });
});

describe("resolveLiveSyncStatus", () => {
  it("reports a dropped stream as reconnecting where streaming is supported (web)", () => {
    expect(resolveLiveSyncStatus("reconnecting", true)).toBe("reconnecting");
  });

  it("never reports reconnecting on runtimes that can only poll", () => {
    expect(resolveLiveSyncStatus("reconnecting", false)).toBe("polling");
  });

  it("passes other states through unchanged", () => {
    for (const status of ["idle", "live", "polling"] as const) {
      expect(resolveLiveSyncStatus(status, false)).toBe(status);
      expect(resolveLiveSyncStatus(status, true)).toBe(status);
    }
  });
});

// QM-67: a removed operator's stream ends with access.revoked.
describe("streamFrameAction", () => {
  it("refreshes on a queue update and stops on a revoked access", () => {
    expect(streamFrameAction('event: queue.updated\ndata: {"reason":"status"}')).toBe("refresh");
    expect(streamFrameAction('event: access.revoked\ndata: {"locationId":"loc_1"}')).toBe("accessLost");
  });

  it("ignores the connected and ping frames", () => {
    expect(streamFrameAction('event: connected\ndata: {"locationId":"loc_1"}')).toBeNull();
    expect(streamFrameAction('event: ping\ndata: {}')).toBeNull();
  });
});

describe("frameLocationId", () => {
  it("reads the location a queue update is about", () => {
    expect(frameLocationId('event: queue.updated\ndata: {"type":"queue.updated","locationId":"clinic_a","reason":"status"}')).toBe("clinic_a");
  });

  it("is null when the frame does not say, or can't be read", () => {
    expect(frameLocationId("event: queue.updated\ndata: {}")).toBeNull();
    expect(frameLocationId("event: queue.updated\ndata: not json")).toBeNull();
    expect(frameLocationId("event: queue.updated")).toBeNull();
    expect(frameLocationId('event: queue.updated\ndata: {"locationId":7}')).toBeNull();
  });
});

describe("mergeRefresh", () => {
  const event = (...locationIds: string[]): LiveRefresh => ({ cause: "event", locationIds });
  const resync: LiveRefresh = { cause: "resync" };

  it("lets an event outrank a resync, whichever came first", () => {
    expect(mergeRefresh(null, resync)).toEqual(resync);
    expect(mergeRefresh(resync, resync)).toEqual(resync);
    expect(mergeRefresh(null, event("a"))).toEqual(event("a"));
    expect(mergeRefresh(resync, event("a"))).toEqual({ ...event("a"), catchUp: true });
    expect(mergeRefresh(event("a"), resync)).toEqual({ ...event("a"), catchUp: true });
  });

  it("adds up the locations of several events, each once", () => {
    expect(mergeRefresh(event("a"), event("b", "a"))).toEqual(event("a", "b"));
  });

  // QM-73: the desk chimes for an event, but not for what a catch-up re-read finds.
  it("keeps the mark of an absorbed resync through later events", () => {
    const merged = mergeRefresh(mergeRefresh(resync, event("a")), event("b"));
    expect(merged).toEqual({ cause: "event", locationIds: ["a", "b"], catchUp: true });
  });
});

describe("streamPath", () => {
  it("names every location, each as its own locationId", () => {
    expect(streamPath(["clinic_a"])).toBe("/queue/stream?locationId=clinic_a");
    expect(streamPath(["clinic_a", "clinic b&c"])).toBe("/queue/stream?locationId=clinic_a&locationId=clinic%20b%26c");
  });
});

/** One open stream response the test feeds by hand. */
function fakeStream(signal: AbortSignal | null | undefined) {
  // ASCII only, so no TextEncoder is needed (the app has no DOM or Node types).
  const encoder = { encode: (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0)) };
  let waiting: { resolve: (r: { done: boolean; value?: Uint8Array }) => void; reject: (e: Error) => void } | null = null;
  const backlog: Array<{ done: boolean; value?: Uint8Array }> = [];
  const deliver = (result: { done: boolean; value?: Uint8Array }) => {
    if (waiting) {
      waiting.resolve(result);
      waiting = null;
    } else backlog.push(result);
  };
  signal?.addEventListener("abort", () => {
    waiting?.reject(new Error("aborted"));
    waiting = null;
  });
  return {
    response: {
      ok: true,
      status: 200,
      body: {
        getReader: () => ({
          read: () =>
            new Promise<{ done: boolean; value?: Uint8Array }>((resolve, reject) => {
              const next = backlog.shift();
              if (next) resolve(next);
              else if (signal?.aborted) reject(new Error("aborted"));
              else waiting = { resolve, reject };
            }),
        }),
      },
    } as unknown as Response,
    send: (event: string, data: unknown = {}) =>
      deliver({ done: false, value: encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`) }),
    raw: (text: string) => deliver({ done: false, value: encoder.encode(text) }),
    end: () => deliver({ done: true }),
    /** The connection breaks while a read is waiting. */
    fail: () => {
      waiting?.reject(new TypeError("network error"));
      waiting = null;
    },
    aborted: () => Boolean(signal?.aborted),
  };
}

type FakeStream = ReturnType<typeof fakeStream>;

function setup(overrides: Partial<LiveSyncOptions> = {}) {
  const streams: FakeStream[] = [];
  const paths: string[] = [];
  const refreshes: RefreshCause[] = [];
  const eventLocations: string[][] = [];
  const statuses: QueueLiveSyncStatus[] = [];
  /** What the next connection attempts get instead of an open stream. */
  const answers: Array<"offline" | Response> = [];
  const authFetch = vi.fn(async (path: string, init?: { signal?: AbortSignal | null }) => {
    paths.push(path);
    const answer = answers.shift();
    if (answer === "offline") throw new TypeError("Network request failed");
    if (answer) return answer;
    const stream = fakeStream(init?.signal);
    streams.push(stream);
    return stream.response;
  });
  const sync = createLiveSync({
    authFetch,
    locationIds: ["clinic_a", "clinic_b"],
    onRefresh: (request) => {
      refreshes.push(request.cause);
      if (request.cause === "event") eventLocations.push([...request.locationIds]);
    },
    onStatus: (status) => void statuses.push(status),
    streamSupported: true,
    ...overrides,
  });
  return { sync, streams, paths, refreshes, eventLocations, statuses, answers, authFetch };
}

const refused = (status: number, code?: string) =>
  ({ ok: false, status, json: async () => ({ error: { code } }) }) as unknown as Response;
/** Lets promise chains (the fetch, the reader, the refresh) run without moving the clock. */
const settle = () => vi.advanceTimersByTimeAsync(0);

describe("createLiveSync", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  // QM-90: one stream for every clinic the visitor holds a ticket at.
  it("opens one stream naming every location, and re-reads once it is connected", async () => {
    const t = setup();
    t.sync.start();
    await settle();
    expect(t.paths).toEqual(["/queue/stream?locationId=clinic_a&locationId=clinic_b"]);
    expect(t.statuses).toEqual(["live"]);
    // Whatever changed between the screen's first load and the stream attaching.
    expect(t.refreshes).toEqual(["resync"]);
    t.sync.stop();
  });

  it("re-reads on every queue update, whichever location it came from", async () => {
    const t = setup();
    t.sync.start();
    await settle();
    t.streams[0]!.send("connected");
    t.streams[0]!.send("queue.updated", { locationId: "clinic_a", reason: "status" });
    await settle();
    t.streams[0]!.send("queue.updated", { locationId: "clinic_b", reason: "call_next" });
    await settle();
    expect(t.refreshes).toEqual(["resync", "event", "event"]);
    expect(t.eventLocations).toEqual([["clinic_a"], ["clinic_b"]]);
    t.sync.stop();
  });

  it("reads a frame that arrives split across chunks", async () => {
    const t = setup();
    t.sync.start();
    await settle();
    t.streams[0]!.raw("event: queue.upd");
    await settle();
    expect(t.refreshes).toEqual(["resync"]);
    t.streams[0]!.raw("ated\ndata: {}\n\n");
    await settle();
    expect(t.refreshes).toEqual(["resync", "event"]);
    t.sync.stop();
  });

  // The safety net: a missed event must not leave a ticket stale for good.
  it("re-reads every minute while the stream is live and silent about changes", async () => {
    const t = setup();
    t.sync.start();
    await settle();
    expect(t.refreshes).toEqual(["resync"]);
    // The server's pings keep the stream alive without asking for anything.
    for (let elapsed = 0; elapsed < 180_000; elapsed += 20_000) {
      await vi.advanceTimersByTimeAsync(20_000);
      t.streams[0]!.send("ping");
    }
    expect(t.refreshes).toEqual(["resync", "resync", "resync", "resync"]);
    expect(t.paths).toHaveLength(1);
    t.sync.stop();
  });

  it("does not run the periodic re-read on top of one an event just caused", async () => {
    const t = setup();
    t.sync.start();
    await settle();
    await vi.advanceTimersByTimeAsync(40_000);
    t.streams[0]!.send("queue.updated");
    await settle();
    expect(t.refreshes).toEqual(["resync", "event"]);
    await vi.advanceTimersByTimeAsync(40_000);
    t.streams[0]!.send("ping");
    // 80 s after connecting, but only 40 s after the last re-read.
    expect(t.refreshes).toEqual(["resync", "event"]);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(t.refreshes).toEqual(["resync", "event", "resync"]);
    t.sync.stop();
  });

  it("gives up a stream that has gone silent and reconnects", async () => {
    const t = setup();
    t.sync.start();
    await settle();
    await vi.advanceTimersByTimeAsync(45_000);
    expect(t.streams[0]!.aborted()).toBe(true);
    expect(t.statuses).toEqual(["live", "reconnecting"]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(t.paths).toHaveLength(2);
    expect(t.statuses).toEqual(["live", "reconnecting", "live"]);
    t.sync.stop();
  });

  // The airplane-mode case: the stream breaks, the network stays away, then comes back.
  it("retries a broken stream every few seconds and catches up the moment it reconnects", async () => {
    const t = setup();
    t.sync.start();
    await settle();
    t.answers.push(...Array.from({ length: 12 }, () => "offline" as const));
    t.streams[0]!.end();
    await settle();
    expect(t.statuses).toEqual(["live", "reconnecting"]);

    // 90 s offline: attempts at 1, 3, 7, 15, 25, 35 ... s, never more than 10 s apart.
    await vi.advanceTimersByTimeAsync(90_000);
    expect(t.paths.length).toBeGreaterThanOrEqual(11);
    const before = t.refreshes.length;

    // Back online: the next attempt is at most 10 s away, and connecting re-reads at once.
    t.answers.length = 0;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(t.statuses.at(-1)).toBe("live");
    expect(t.refreshes.slice(before)).toContain("resync");
    t.sync.stop();
  });

  it("re-reads every 15 s while the stream is down, so ordinary requests still keep the screen fresh", async () => {
    const t = setup();
    t.answers.push(...Array.from({ length: 20 }, () => refused(503)));
    t.sync.start();
    await settle();
    expect(t.statuses).toEqual(["reconnecting"]);
    await vi.advanceTimersByTimeAsync(46_000);
    expect(t.refreshes).toEqual(["resync", "resync", "resync"]);
    t.sync.stop();
  });

  // A connection black-holed by a network switch or a captive portal never fails by itself.
  it("re-reads while a connection never answers, then gives it up and tries again", async () => {
    const signals: AbortSignal[] = [];
    const t = setup({
      authFetch: (_path, init) => {
        if (init?.signal) signals.push(init.signal);
        return new Promise<Response>(() => undefined);
      },
    });
    t.sync.start();
    await vi.advanceTimersByTimeAsync(31_000);
    expect(t.refreshes).toEqual(["resync", "resync"]);
    expect(t.statuses).toEqual([]);
    expect(signals).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(14_000);
    expect(signals[0]!.aborted).toBe(true);
    expect(t.statuses).toEqual(["reconnecting"]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(signals).toHaveLength(2);
    t.sync.stop();
  });

  // The only clinic listened to was deleted: nothing is broken, so no "Reconnecting" banner.
  it("shows no outage when none of the locations exists any more, and asks again a minute later", async () => {
    const t = setup();
    t.answers.push(refused(404, "LOCATION_NOT_FOUND"));
    t.sync.start();
    await settle();
    expect(t.statuses).toEqual([]);
    await vi.advanceTimersByTimeAsync(59_000);
    expect(t.paths).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(t.paths).toHaveLength(2);
    t.sync.stop();
  });

  it("waits a minute after a refusal such as a rate limit", async () => {
    const t = setup();
    t.answers.push(refused(429, "RATE_LIMITED"));
    t.sync.start();
    await settle();
    expect(t.statuses).toEqual(["reconnecting"]);
    await vi.advanceTimersByTimeAsync(59_000);
    expect(t.paths).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(t.paths).toHaveLength(2);
    expect(t.statuses).toEqual(["reconnecting", "live"]);
    t.sync.stop();
  });

  it("backs off when the server keeps closing the stream straight away", async () => {
    const t = setup();
    t.sync.start();
    await settle();
    for (let i = 0; i < 6; i++) {
      t.streams.at(-1)!.end();
      await vi.advanceTimersByTimeAsync(reconnectDelayMs(i + 1, false));
    }
    // 1 + 2 + 4 + 8 + 10 + 10 s for six reconnects, not six in six seconds.
    expect(t.paths).toHaveLength(7);
    t.sync.stop();
  });

  it.each(["end", "fail"] as const)(
    "starts the waits over after a stream that had been up for a while (%s)",
    async (how) => {
      const t = setup();
      t.answers.push("offline", "offline", "offline");
      t.sync.start();
      await vi.advanceTimersByTimeAsync(7_000);
      expect(t.statuses.at(-1)).toBe("live");
      await vi.advanceTimersByTimeAsync(20_000);
      t.streams[0]![how]();
      await settle();
      expect(t.statuses.at(-1)).toBe("reconnecting");
      const attempts = t.paths.length;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(t.paths).toHaveLength(attempts + 1);
      t.sync.stop();
    },
  );

  describe("wake (back to the foreground, or back online)", () => {
    it("re-reads at once and reconnects a stream that was waiting to be retried", async () => {
      const t = setup();
      t.answers.push("offline", "offline", "offline", "offline", "offline");
      t.sync.start();
      await vi.advanceTimersByTimeAsync(16_000);
      expect(t.statuses.at(-1)).toBe("reconnecting");
      const attempts = t.paths.length;
      const before = t.refreshes.length;

      t.answers.length = 0;
      t.sync.wake("foreground");
      await settle();
      expect(t.paths).toHaveLength(attempts + 1);
      expect(t.statuses.at(-1)).toBe("live");
      expect(t.refreshes.length).toBeGreaterThan(before);
      t.sync.stop();
    });

    it("leaves alone a stream heard from a moment ago", async () => {
      const t = setup();
      t.sync.start();
      await settle();
      await vi.advanceTimersByTimeAsync(10_000);
      t.sync.wake("foreground");
      await settle();
      expect(t.paths).toHaveLength(1);
      expect(t.refreshes).toEqual(["resync", "resync"]);
      t.sync.stop();
    });

    it("replaces a stream that has been quiet longer than the server's ping", async () => {
      const t = setup({ silenceMs: 10 * 60_000 });
      t.sync.start();
      await settle();
      await vi.advanceTimersByTimeAsync(31_000);
      t.sync.wake("foreground");
      await settle();
      expect(t.streams[0]!.aborted()).toBe(true);
      expect(t.paths).toHaveLength(2);
      expect(t.statuses.at(-1)).toBe("live");
      t.sync.stop();
    });

    // After a short drop the old socket is often dead without having failed.
    it("replaces even a stream heard from a moment ago when the network has just come back", async () => {
      const t = setup();
      t.sync.start();
      await settle();
      await vi.advanceTimersByTimeAsync(5_000);
      t.sync.wake("online");
      await settle();
      expect(t.streams[0]!.aborted()).toBe(true);
      expect(t.paths).toHaveLength(2);
      expect(t.statuses).toEqual(["live"]);
      t.sync.stop();
    });

    it("starts again a connection that has been waiting for an answer", async () => {
      let calls = 0;
      const t = setup({
        authFetch: () => {
          calls += 1;
          return new Promise<Response>(() => undefined);
        },
      });
      t.sync.start();
      await vi.advanceTimersByTimeAsync(2_000);
      t.sync.wake("foreground");
      await settle();
      // Two seconds is an ordinary wait for a response.
      expect(calls).toBe(1);
      await vi.advanceTimersByTimeAsync(4_000);
      t.sync.wake("foreground");
      await settle();
      expect(calls).toBe(2);
      t.sync.stop();
    });

    // QM-91 with no clinic left to listen to: coming back to the app still re-reads the tickets.
    it("re-reads with no location at all, without opening a stream or polling", async () => {
      const t = setup({ locationIds: [] });
      t.sync.start();
      await vi.advanceTimersByTimeAsync(120_000);
      expect(t.paths).toEqual([]);
      expect(t.refreshes).toEqual([]);
      t.sync.wake("foreground");
      await settle();
      expect(t.refreshes).toEqual(["resync"]);
      expect(t.paths).toEqual([]);
      t.sync.stop();
    });
  });

  describe("refreshes never overlap", () => {
    it("runs one more after the one in flight, however many were asked for, and an event outranks a resync", async () => {
      const finish: Array<() => void> = [];
      const asked: LiveRefresh[] = [];
      const t = setup({
        onRefresh: (request) => {
          asked.push(request);
          return new Promise<void>((resolve) => finish.push(resolve));
        },
      });
      t.sync.start();
      await settle();
      expect(asked).toEqual([{ cause: "resync" }]);

      t.streams[0]!.send("queue.updated", { locationId: "clinic_a" });
      t.streams[0]!.send("queue.updated", { locationId: "clinic_b" });
      t.sync.wake("foreground");
      await settle();
      expect(asked).toHaveLength(1);

      finish.shift()!();
      await settle();
      // One re-read for all three, and it still says which clinics changed, and that it is also a catch-up.
      expect(asked.slice(1)).toEqual([{ cause: "event", locationIds: ["clinic_a", "clinic_b"], catchUp: true }]);
      finish.shift()!();
      await settle();
      expect(asked).toHaveLength(2);
      t.sync.stop();
    });

    it("keeps going after a refresh that throws", async () => {
      let calls = 0;
      const t = setup({
        onRefresh: () => {
          calls += 1;
          if (calls === 1) throw new Error("load failed");
        },
      });
      t.sync.start();
      await settle();
      t.streams[0]!.send("queue.updated");
      await settle();
      expect(calls).toBe(2);
      t.sync.stop();
    });
  });

  it("only polls on a runtime that can't read streams, and shows no reconnecting state", async () => {
    const t = setup({ streamSupported: false });
    t.answers.push({ ok: true, status: 200, body: null } as unknown as Response);
    t.sync.start();
    await settle();
    expect(t.statuses).toEqual(["polling"]);
    await vi.advanceTimersByTimeAsync(46_000);
    expect(t.refreshes).toEqual(["resync", "resync", "resync"]);
    expect(t.paths).toHaveLength(1);
    t.sync.stop();
  });

  // QM-67: unchanged by this work.
  describe("lost access", () => {
    it("stops for good when the screen confirms the location is gone", async () => {
      const t = setup({ locationIds: ["loc_1"], onAccessLost: () => "stop" });
      t.sync.start();
      await settle();
      t.streams[0]!.send("access.revoked", { locationId: "loc_1" });
      await settle();
      expect(t.statuses).toEqual(["live", "idle"]);
      await vi.advanceTimersByTimeAsync(300_000);
      expect(t.paths).toHaveLength(1);
      expect(t.refreshes).toEqual(["resync"]);
    });

    it("keeps trying when the refusal is not confirmed", async () => {
      const t = setup({ locationIds: ["loc_1"], onAccessLost: () => "retry" });
      t.answers.push(refused(403, "FORBIDDEN"));
      t.sync.start();
      await settle();
      expect(t.statuses).toEqual(["reconnecting"]);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(t.statuses.at(-1)).toBe("live");
      t.sync.stop();
    });

    // QM-130: the API answers a location the operator may no longer run like an unknown one.
    it("asks the screen about a 404 LOCATION_NOT_FOUND, and stops when it confirms", async () => {
      const onAccessLost = vi.fn(() => "stop" as const);
      const t = setup({ locationIds: ["loc_1"], onAccessLost });
      t.answers.push(refused(404, "LOCATION_NOT_FOUND"));
      t.sync.start();
      await settle();
      expect(onAccessLost).toHaveBeenCalledTimes(1);
      // Still idle: it never went live.
      expect(t.statuses).toEqual([]);
      await vi.advanceTimersByTimeAsync(300_000);
      expect(t.paths).toHaveLength(1);
    });

    it("treats a 404 that is not the API's own as any other 404", async () => {
      const onAccessLost = vi.fn(() => "stop" as const);
      const t = setup({ locationIds: ["loc_1"], onAccessLost });
      t.answers.push(refused(404, undefined));
      t.sync.start();
      await settle();
      expect(onAccessLost).not.toHaveBeenCalled();
      expect(t.statuses).toEqual([]);
      t.sync.stop();
    });

    it("treats a 403 that is not the API's own as any other refusal", async () => {
      const onAccessLost = vi.fn(() => "stop" as const);
      const t = setup({ locationIds: ["loc_1"], onAccessLost });
      t.answers.push(refused(403, undefined));
      t.sync.start();
      await settle();
      expect(onAccessLost).not.toHaveBeenCalled();
      expect(t.statuses).toEqual(["reconnecting"]);
      t.sync.stop();
    });
  });

  it("does nothing more once stopped", async () => {
    const t = setup();
    t.sync.start();
    await settle();
    t.sync.stop();
    expect(t.streams[0]!.aborted()).toBe(true);
    t.sync.wake("foreground");
    await vi.advanceTimersByTimeAsync(300_000);
    expect(t.paths).toHaveLength(1);
    expect(t.refreshes).toEqual(["resync"]);
    expect(t.statuses).toEqual(["live"]);
  });
});

// The native app. With Expo's fetch (the global one in SDK 58) a stream answers on its headers and
// is read like a browser's. React Native's own fetch only answers when the response ends, which
// for a stream is never.
describe("a runtime not known to stream (native)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const neverAnswers = () => {
    const signals: AbortSignal[] = [];
    const authFetch = (_path: string, init?: { signal?: AbortSignal | null }) => {
      if (init?.signal) signals.push(init.signal);
      return new Promise<Response>(() => undefined);
    };
    return { signals, authFetch };
  };

  it("streams once the first response shows it can", async () => {
    const t = setup({ streamSupported: false });
    t.sync.start();
    await settle();
    expect(t.statuses).toEqual(["live"]);
    t.streams[0]!.send("queue.updated", { locationId: "clinic_a" });
    await settle();
    expect(t.refreshes).toEqual(["resync", "event"]);
    // Confirmed to stream, so a drop is a drop: it is retried, and shown as reconnecting.
    t.streams[0]!.end();
    await settle();
    expect(t.statuses).toEqual(["live", "reconnecting"]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(t.paths).toHaveLength(2);
    t.sync.stop();
  });

  it("stops opening streams when the first two are never answered, and polls instead", async () => {
    const { signals, authFetch } = neverAnswers();
    const t = setup({ streamSupported: false, authFetch });
    t.sync.start();
    await vi.advanceTimersByTimeAsync(45_000);
    expect(signals).toHaveLength(1);
    expect(signals[0]!.aborted).toBe(true);
    expect(t.statuses).toEqual(["polling"]);
    // One more try a second later, given up after another 45 seconds.
    await vi.advanceTimersByTimeAsync(46_000);
    expect(signals).toHaveLength(2);
    expect(signals[1]!.aborted).toBe(true);

    const before = t.refreshes.length;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    // Ten minutes on: not one more stream, and the tickets re-read every 15 seconds.
    expect(signals).toHaveLength(2);
    expect(t.refreshes.length - before).toBe(40);
    expect(t.statuses).toEqual(["polling"]);
    t.sync.stop();
  });

  it("tries a stream once more each time the app comes back", async () => {
    const { signals, authFetch } = neverAnswers();
    const t = setup({ streamSupported: false, authFetch });
    t.sync.start();
    await vi.advanceTimersByTimeAsync(91_000);
    expect(signals).toHaveLength(2);
    t.sync.wake("foreground");
    await settle();
    expect(signals).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(signals).toHaveLength(3);
    expect(signals[2]!.aborted).toBe(true);
    t.sync.stop();
  });

  // A server waking from idle can take about a minute to answer the first request.
  it("streams when the first connection goes unanswered and the next one answers, without a foreground", async () => {
    let calls = 0;
    const t = setup({ streamSupported: false });
    const answer = t.authFetch.getMockImplementation()!;
    t.authFetch.mockImplementation((path, init) => {
      calls += 1;
      return calls === 1 ? new Promise<Response>(() => undefined) : answer(path, init);
    });
    t.sync.start();
    await vi.advanceTimersByTimeAsync(46_000);
    expect(calls).toBe(2);
    expect(t.statuses).toEqual(["polling", "live"]);
    t.streams[0]!.send("queue.updated", { locationId: "clinic_a" });
    await settle();
    expect(t.refreshes.at(-1)).toBe("event");
    t.sync.stop();
  });

  it("retries an unanswered connection as a network fault once the runtime has streamed", async () => {
    let hang = false;
    const t = setup({ streamSupported: false });
    const answer = t.authFetch.getMockImplementation()!;
    t.authFetch.mockImplementation((path, init) => {
      if (!hang) return answer(path, init);
      t.paths.push(path);
      return new Promise<Response>(() => undefined);
    });
    t.sync.start();
    await settle();
    expect(t.statuses).toEqual(["live"]);
    hang = true;
    t.streams[0]!.end();
    await settle();
    expect(t.statuses).toEqual(["live", "reconnecting"]);
    // Each unanswered attempt is given 45 seconds, then retried: never given up as "can't stream".
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(t.paths.length).toBeGreaterThan(5);
    expect(t.statuses).toEqual(["live", "reconnecting"]);
    t.sync.stop();
  });
});

describe("a re-read that never settles", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  // 3 x (20 s + 2 s) is the slowest single read; the limit is twice that.
  const STALL_MS = 132_000;

  it("is waited for through a slow read, then stops holding up the next one", async () => {
    let calls = 0;
    let finishFirst: () => void = () => undefined;
    const t = setup({
      // The fake stream sends no pings; keep the silence limit out of this.
      silenceMs: 60 * 60_000,
      onRefresh: () => {
        calls += 1;
        return calls === 1 ? new Promise<void>((resolve) => (finishFirst = resolve)) : undefined;
      },
    });
    t.sync.start();
    await settle();
    t.streams[0]!.send("queue.updated", { locationId: "clinic_a" });
    // Longer than one read's worst case (63 s): still waited for.
    await vi.advanceTimersByTimeAsync(STALL_MS - 1_000);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls).toBe(2);

    // The first one finishing late starts nothing: the next re-read is the periodic one.
    finishFirst();
    await settle();
    expect(calls).toBe(2);
    await vi.advanceTimersByTimeAsync(59_000);
    expect(calls).toBe(2);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls).toBe(3);
    t.sync.stop();
  });

  it("leaves no timer behind when the sync stops", async () => {
    let calls = 0;
    const t = setup({
      onRefresh: () => {
        calls += 1;
        return new Promise<void>(() => undefined);
      },
    });
    t.sync.start();
    await settle();
    t.sync.stop();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(calls).toBe(1);
  });
});

describe("locationSetKey", () => {
  // The hook reopens the stream when this key changes, and only then.
  it("is the same for the same locations in a new array, and differs when the set changes", () => {
    const ids = ["clinic_a", "clinic_b"];
    expect(locationSetKey([...ids])).toBe(locationSetKey(ids));
    expect(locationSetKey(["clinic_a"])).not.toBe(locationSetKey(ids));
    expect(locationSetKey([])).not.toBe(locationSetKey(["clinic_a"]));
  });
});

// What the hook does with a live sync: the wiring between the app's signals and `wake`.
describe("runLiveSync", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function run(overrides: Partial<LiveSyncOptions> = {}) {
    const listeners = { foreground: new Set<() => void>(), online: new Set<() => void>() };
    const listen = (set: Set<() => void>) => (listener: () => void) => {
      set.add(listener);
      return () => void set.delete(listener);
    };
    const paths: string[] = [];
    const signals: AbortSignal[] = [];
    const refreshes: RefreshCause[] = [];
    const stop = runLiveSync(
      {
        authFetch: async (path, init) => {
          paths.push(path);
          if (init?.signal) signals.push(init.signal);
          return fakeStream(init?.signal).response;
        },
        locationIds: ["clinic_a"],
        onRefresh: (request) => void refreshes.push(request.cause),
        onStatus: () => undefined,
        streamSupported: true,
        ...overrides,
      },
      { onForeground: listen(listeners.foreground), onNetworkBack: listen(listeners.online) },
    );
    const fire = (set: Set<() => void>) => [...set].forEach((listener) => listener());
    return { stop, listeners, paths, signals, refreshes, fire };
  }

  it("opens the stream, and re-reads when the app comes back to the front", async () => {
    const t = run();
    await settle();
    expect(t.paths).toEqual(["/queue/stream?locationId=clinic_a"]);
    expect(t.refreshes).toEqual(["resync"]);
    t.fire(t.listeners.foreground);
    await settle();
    expect(t.refreshes).toEqual(["resync", "resync"]);
    expect(t.paths).toHaveLength(1);
    t.stop();
  });

  it("replaces the stream when the network comes back", async () => {
    const t = run();
    await settle();
    t.fire(t.listeners.online);
    await settle();
    expect(t.signals[0]!.aborted).toBe(true);
    expect(t.paths).toHaveLength(2);
    t.stop();
  });

  // QM-91: signed in with nothing to listen to still catches up on coming back.
  it("with no location opens nothing, and still re-reads on coming back", async () => {
    const t = run({ locationIds: [] });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(t.paths).toEqual([]);
    expect(t.refreshes).toEqual([]);
    t.fire(t.listeners.foreground);
    await settle();
    expect(t.refreshes).toEqual(["resync"]);
    t.stop();
  });

  it("ends everything on stop: the stream, the timers and both listeners", async () => {
    const t = run();
    await settle();
    expect(t.listeners.foreground.size).toBe(1);
    expect(t.listeners.online.size).toBe(1);
    t.stop();
    expect(t.signals[0]!.aborted).toBe(true);
    expect(t.listeners.foreground.size).toBe(0);
    expect(t.listeners.online.size).toBe(0);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(t.paths).toHaveLength(1);
    expect(t.refreshes).toEqual(["resync"]);
  });
});
