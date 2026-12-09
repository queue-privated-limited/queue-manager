import { afterEach, describe, expect, it, vi } from "vitest";
import type { QueueStatus } from "@qm/shared";
import { CHIME_QUIET_AFTER_DESK_MS, chimeQuiet, createArrivalWatch, newArrivals } from "./arrivals";

// QM-73: the desk chimes only for visitors who just joined.
const entry = (id: string, status: QueueStatus = "WAITING") => ({ id, status });
const none = new Set<string>();
const event = { cause: "event" as const, sameLocation: true, ownIds: none };

describe("newArrivals", () => {
  it("finds none on the first load", () => {
    expect(newArrivals(null, [entry("a")], event)).toEqual([]);
  });

  it("finds none on a catch-up re-read, even with new entries", () => {
    expect(newArrivals(new Set(["a"]), [entry("a"), entry("b")], { ...event, cause: "resync" })).toEqual([]);
  });

  it("finds none after switching location", () => {
    expect(newArrivals(new Set(["a"]), [entry("x")], { ...event, sameLocation: false })).toEqual([]);
  });

  it("finds a visitor who joined", () => {
    expect(newArrivals(new Set(["a"]), [entry("a"), entry("b")], event)).toEqual([entry("b")]);
  });

  it("finds each of two visitors who joined together", () => {
    expect(newArrivals(new Set(["a"]), [entry("a"), entry("b"), entry("c")], event)).toEqual([entry("b"), entry("c")]);
  });

  it("leaves out the desk's own walk-in", () => {
    expect(newArrivals(new Set(["a"]), [entry("a"), entry("w")], { ...event, ownIds: new Set(["w"]) })).toEqual([]);
  });

  it("leaves out a visitor brought back from Missed today", () => {
    // Seen ids include the missed list; bringing back keeps the entry id.
    expect(newArrivals(new Set(["a", "m"]), [entry("a"), entry("m")], event)).toEqual([]);
  });

  it("leaves out an entry whose status changed", () => {
    expect(newArrivals(new Set(["a"]), [entry("a", "IN_PROGRESS")], event)).toEqual([]);
  });

  it("finds a visitor already notified: one who joins near the front is notified at once", () => {
    expect(newArrivals(new Set(["a"]), [entry("a"), entry("n", "NOTIFIED")], event)).toEqual([entry("n", "NOTIFIED")]);
  });

  it("leaves out entries that are not waiting", () => {
    expect(newArrivals(new Set(["a"]), [entry("p", "IN_PROGRESS")], event)).toEqual([]);
  });

  it("leaves out an entry created before the desk started watching", () => {
    const old = { id: "o", status: "WAITING" as const, createdAt: "2026-12-08T08:00:00.000Z" };
    const fresh = { id: "f", status: "WAITING" as const, createdAt: "2026-12-08T10:00:00.000Z" };
    const notBefore = Date.parse("2026-12-08T09:00:00.000Z");
    expect(newArrivals(new Set(["a"]), [old, fresh], { ...event, notBefore })).toEqual([fresh]);
  });
});

describe("createArrivalWatch", () => {
  // The server's time of the desk's first read at the location.
  const t0 = "2026-12-08T10:00:00.000Z";
  afterEach(() => vi.useRealTimers());
  const joined = (id: string, status: QueueStatus = "WAITING") => ({ id, status, createdAt: "2026-12-08T10:01:00.000Z" });

  function watching(locationId = "loc_a") {
    const watch = createArrivalWatch();
    watch.readStarted("desk");
    expect(watch.readLanded(locationId, [joined("a")], [], t0)).toEqual([]);
    return watch;
  }

  it("finds a visitor on the re-read an event asked for", () => {
    const watch = watching();
    watch.readStarted("event");
    expect(watch.readLanded("loc_a", [joined("a"), joined("b")], [], t0)).toEqual([joined("b")]);
  });

  it("still finds the visitor when a desk reload replaces the event's re-read", () => {
    const watch = watching();
    watch.readStarted("event"); // dropped: never lands
    watch.readStarted("desk");
    expect(watch.readLanded("loc_a", [joined("a"), joined("b")], [], t0)).toEqual([joined("b")]);
  });

  it("finds a visitor only once", () => {
    const watch = watching();
    watch.readStarted("event");
    watch.readLanded("loc_a", [joined("a"), joined("b")], [], t0);
    watch.readStarted("event");
    expect(watch.readLanded("loc_a", [joined("a"), joined("b")], [], t0)).toEqual([]);
  });

  it("finds none on a desk reload with no event, but remembers what it saw", () => {
    const watch = watching();
    watch.readStarted("desk");
    expect(watch.readLanded("loc_a", [joined("a"), joined("b")], [], t0)).toEqual([]);
    watch.readStarted("event");
    expect(watch.readLanded("loc_a", [joined("a"), joined("b")], [], t0)).toEqual([]);
  });

  it("finds none when a catch-up re-read replaces the event's re-read", () => {
    const watch = watching();
    watch.readStarted("event");
    watch.readStarted("catchUp");
    expect(watch.readLanded("loc_a", [joined("a"), joined("b")], [], t0)).toEqual([]);
  });

  it("leaves out the desk's own walk-in", () => {
    const watch = watching();
    watch.addOwn("w");
    watch.readStarted("event");
    expect(watch.readLanded("loc_a", [joined("a"), joined("w")], [], t0)).toEqual([]);
  });

  it("leaves out a visitor brought back from Missed today", () => {
    const watch = createArrivalWatch();
    watch.readLanded("loc_a", [joined("a")], [{ id: "m" }], t0);
    watch.readStarted("event");
    expect(watch.readLanded("loc_a", [joined("a"), joined("m")], [], t0)).toEqual([]);
  });

  it("leaves out a no-show from before the desk opened, beyond the missed list", () => {
    const watch = watching();
    watch.readStarted("event");
    const old = { id: "o", status: "WAITING" as const, createdAt: "2026-12-08T07:00:00.000Z" };
    expect(watch.readLanded("loc_a", [joined("a"), old], [], t0)).toEqual([]);
  });

  it("still chimes on a device clock an hour fast: only the server's clock counts", () => {
    vi.useFakeTimers({ now: Date.parse("2026-12-08T11:00:00.000Z") });
    const watch = watching();
    watch.readStarted("event");
    expect(watch.readLanded("loc_a", [joined("a"), joined("b")], [], t0)).toEqual([joined("b")]);
  });

  it("does not chime for an old no-show brought back on a device clock an hour slow", () => {
    vi.useFakeTimers({ now: Date.parse("2026-12-08T09:00:00.000Z") });
    const watch = watching();
    watch.readStarted("event");
    const old = { id: "o", status: "WAITING" as const, createdAt: "2026-12-08T09:30:00.000Z" };
    expect(watch.readLanded("loc_a", [joined("a"), old], [], t0)).toEqual([]);
  });

  it("after an empty first read, chimes for a joiner but not for an old no-show brought back", () => {
    const watch = createArrivalWatch();
    expect(watch.readLanded("loc_a", [], [], t0)).toEqual([]);
    watch.readStarted("event");
    const old = { id: "o", status: "WAITING" as const, createdAt: "2026-12-08T08:00:00.000Z" };
    expect(watch.readLanded("loc_a", [old, joined("b")], [], t0)).toEqual([joined("b")]);
  });

  it("leaves the time check out when the API sends no serverTime", () => {
    const watch = createArrivalWatch();
    watch.readLanded("loc_a", [joined("a")], [], undefined);
    watch.readStarted("event");
    const old = { id: "o", status: "WAITING" as const, createdAt: "2026-12-08T08:00:00.000Z" };
    expect(watch.readLanded("loc_a", [joined("a"), old], [], undefined)).toEqual([old]);
  });

  // The visitor the event announced is still new when a later desk reload lands; a catch-up in
  // between (the stream dropped, so the read failed) forgets it.
  it("keeps an event whose re-read failed until a re-read lands, unless a catch-up comes first", () => {
    const failedThenDesk = watching();
    failedThenDesk.readStarted("event"); // fails: never lands
    failedThenDesk.readStarted("desk");
    expect(failedThenDesk.readLanded("loc_a", [joined("a"), joined("b")], [], t0)).toEqual([joined("b")]);

    const failedThenCatchUp = watching();
    failedThenCatchUp.readStarted("event"); // fails
    failedThenCatchUp.readStarted("catchUp"); // fails too
    failedThenCatchUp.readStarted("desk");
    expect(failedThenCatchUp.readLanded("loc_a", [joined("a"), joined("b")], [], t0)).toEqual([]);
  });

  // QM-108: the stream reconnects, so a catch-up starts; a desk action's reload replaces it, and
  // live sync's queued event re-read replaces that. No catch-up landed, so the visitors who joined
  // during the disconnect are not news.
  it("finds none when a desk reload and an event re-read replace a catch-up that never landed", () => {
    const watch = watching();
    watch.readStarted("catchUp"); // replaced: never lands
    watch.readStarted("desk"); // replaced: never lands
    watch.readStarted("event");
    expect(watch.readLanded("loc_a", [joined("a"), joined("b"), joined("c")], [], t0)).toEqual([]);
  });

  it("finds none when an event re-read replaces a catch-up that never landed", () => {
    const watch = watching();
    watch.readStarted("catchUp"); // replaced: never lands
    watch.readStarted("event");
    expect(watch.readLanded("loc_a", [joined("a"), joined("b")], [], t0)).toEqual([]);
  });

  it("chimes once for a visitor who joins after the first read since a reconnect lands", () => {
    const watch = watching();
    watch.readStarted("catchUp");
    watch.readStarted("desk");
    watch.readStarted("event");
    watch.readLanded("loc_a", [joined("a"), joined("b")], [], t0);
    watch.readStarted("event");
    expect(watch.readLanded("loc_a", [joined("a"), joined("b"), joined("c")], [], t0)).toEqual([joined("c")]);
    watch.readStarted("event");
    expect(watch.readLanded("loc_a", [joined("a"), joined("b"), joined("c")], [], t0)).toEqual([]);
  });

  it("starts afresh at another location, and after a reset", () => {
    const watch = watching("loc_a");
    watch.readStarted("event");
    expect(watch.readLanded("loc_b", [joined("x")], [], t0)).toEqual([]);
    watch.reset();
    watch.readStarted("event");
    expect(watch.readLanded("loc_b", [joined("x"), joined("y")], [], t0)).toEqual([]);
  });
});

describe("chimeQuiet", () => {
  it("is quiet while the desk's own walk-in is in flight", () => {
    expect(chimeQuiet(10_000, { inFlight: 1, lastSettledAt: null })).toBe(true);
  });

  it("is quiet for a short while after the desk's own walk-in settles", () => {
    expect(chimeQuiet(10_000, { inFlight: 0, lastSettledAt: 10_000 - CHIME_QUIET_AFTER_DESK_MS + 1 })).toBe(true);
    expect(chimeQuiet(10_000, { inFlight: 0, lastSettledAt: 10_000 - CHIME_QUIET_AFTER_DESK_MS })).toBe(false);
  });

  it("is not quiet when the desk has made no walk-in", () => {
    expect(chimeQuiet(10_000, { inFlight: 0, lastSettledAt: null })).toBe(false);
  });
});
