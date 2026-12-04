import { describe, expect, it } from "vitest";
import { liveQueueState } from "./liveQueueState";

// QM-32: the live queue must never show "No active tokens" before it has actually loaded.
describe("liveQueueState", () => {
  it("is loading until the first response arrives", () => {
    expect(liveQueueState({ loaded: false, error: null, count: 0 })).toBe("loading");
  });

  it("is an error (with retry), not empty, when the first load fails", () => {
    expect(liveQueueState({ loaded: false, error: "Network error", count: 0 })).toBe("error");
  });

  it("is empty only after a successful load returned no entries", () => {
    expect(liveQueueState({ loaded: true, error: null, count: 0 })).toBe("empty");
  });

  it("keeps showing the last list when a later refresh fails", () => {
    expect(liveQueueState({ loaded: true, error: "Network error", count: 3 })).toBe("list");
    expect(liveQueueState({ loaded: true, error: "Network error", count: 0 })).toBe("empty");
  });
});
