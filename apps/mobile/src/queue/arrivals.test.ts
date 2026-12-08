import { describe, expect, it } from "vitest";
import type { QueueStatus } from "@qm/shared";
import { CHIME_QUIET_AFTER_DESK_MS, chimeQuiet, newArrivals } from "./arrivals";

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

  it("leaves out entries that are not waiting", () => {
    expect(newArrivals(new Set(["a"]), [entry("n", "NOTIFIED"), entry("p", "IN_PROGRESS")], event)).toEqual([]);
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
