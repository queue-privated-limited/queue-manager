import { describe, expect, it } from "vitest";
import { ringProgress } from "./ringProgress";

// QM-53: the token ring fills as people ahead of you are served, measured from the first
// position this screen saw (the API doesn't report how many were ahead at join time).
describe("ringProgress", () => {
  it("starts empty when people are ahead", () => {
    expect(ringProgress({ firstSeenAhead: 4, aheadNow: 4, status: "WAITING" })).toBe(0);
  });

  it("fills in proportion to people served since first seen", () => {
    expect(ringProgress({ firstSeenAhead: 4, aheadNow: 3, status: "WAITING" })).toBeCloseTo(0.25);
    expect(ringProgress({ firstSeenAhead: 4, aheadNow: 1, status: "NOTIFIED" })).toBeCloseTo(0.75);
  });

  it("is full when it's your turn or you're being served", () => {
    expect(ringProgress({ firstSeenAhead: 4, aheadNow: 0, status: "NOTIFIED" })).toBe(1);
    expect(ringProgress({ firstSeenAhead: 0, aheadNow: 0, status: "WAITING" })).toBe(1);
    expect(ringProgress({ firstSeenAhead: 3, aheadNow: 2, status: "IN_PROGRESS" })).toBe(1);
  });

  it("never goes backwards past empty or beyond full (e.g. the queue grows)", () => {
    expect(ringProgress({ firstSeenAhead: 2, aheadNow: 5, status: "WAITING" })).toBe(0);
    expect(ringProgress({ firstSeenAhead: -1, aheadNow: 0, status: "WAITING" })).toBe(1);
  });
});
