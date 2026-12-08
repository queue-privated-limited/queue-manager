import { describe, expect, it } from "vitest";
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
  const now = Date.parse("2026-12-08T10:00:00.000Z");
  const joined = (id: string, status: QueueStatus = "WAITING") => ({ id, status, createdAt: "2026-12-08T10:01:00.000Z" });

  function watching(locationId = "loc_a") {
    const watch = createArrivalWatch();
    watch.readStarted("desk");
    expect(watch.readLanded(locationId, [joined("a")], [], now)).toEqual([]);
    return watch;
  }

  it("finds a visitor on the re-read an event asked for", () => {
    const watch = watching();
    watch.readStarted("event");
    expect(watch.readLanded("loc_a", [joined("a"), joined("b")], [], now)).toEqual([joined("b")]);
  });

  it("still finds the visitor when a desk reload replaces the event's re-read", () => {
    const watch = watching();
    watch.readStarted("event"); // dropped: never lands
    watch.readStarted("desk");
    expect(watch.readLanded("loc_a", [joined("a"), joined("b")], [], now)).toEqual([joined("b")]);
  });

  it("finds a visitor only once", () => {
    const watch = watching();
    watch.readStarted("event");
    watch.readLanded("loc_a", [joined("a"), joined("b")], [], now);
    watch.readStarted("event");
    expect(watch.readLanded("loc_a", [joined("a"), joined("b")], [], now)).toEqual([]);
  });

  it("finds none on a desk reload with no event, but remembers what it saw", () => {
    const watch = watching();
    watch.readStarted("desk");
    expect(watch.readLanded("loc_a", [joined("a"), joined("b")], [], now)).toEqual([]);
    watch.readStarted("event");
    expect(watch.readLanded("loc_a", [joined("a"), joined("b")], [], now)).toEqual([]);
  });

  it("finds none when a catch-up re-read replaces the event's re-read", () => {
    const watch = watching();
    watch.readStarted("event");
    watch.readStarted("catchUp");
    expect(watch.readLanded("loc_a", [joined("a"), joined("b")], [], now)).toEqual([]);
  });

  it("leaves out the desk's own walk-in", () => {
    const watch = watching();
    watch.addOwn("w");
    watch.readStarted("event");
    expect(watch.readLanded("loc_a", [joined("a"), joined("w")], [], now)).toEqual([]);
  });

  it("leaves out a visitor brought back from Missed today", () => {
    const watch = createArrivalWatch();
    watch.readLanded("loc_a", [joined("a")], [{ id: "m" }], now);
    watch.readStarted("event");
    expect(watch.readLanded("loc_a", [joined("a"), joined("m")], [], now)).toEqual([]);
  });

  it("leaves out a no-show from before the desk opened, beyond the missed list", () => {
    const watch = watching();
    watch.readStarted("event");
    const old = { id: "o", status: "WAITING" as const, createdAt: "2026-12-08T07:00:00.000Z" };
    expect(watch.readLanded("loc_a", [joined("a"), old], [], now)).toEqual([]);
  });

  it("starts afresh at another location, and after a reset", () => {
    const watch = watching("loc_a");
    watch.readStarted("event");
    expect(watch.readLanded("loc_b", [joined("x")], [], now)).toEqual([]);
    watch.reset();
    watch.readStarted("event");
    expect(watch.readLanded("loc_b", [joined("x"), joined("y")], [], now)).toEqual([]);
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
