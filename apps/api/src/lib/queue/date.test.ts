import { describe, expect, it } from "vitest";
import { getLocationQueueDate } from "./date";

describe("getLocationQueueDate", () => {
  it("computes the local calendar date in Asia/Kolkata across UTC midnight", () => {
    // 2026-12-04 20:00 UTC is already 2026-12-05 01:30 IST (+05:30)
    const utcEvening = new Date("2026-12-04T20:00:00.000Z");
    const istDate = getLocationQueueDate("Asia/Kolkata", utcEvening);
    const nyDate = getLocationQueueDate("America/New_York", utcEvening);

    expect(istDate.toISOString()).toBe("2026-12-05T00:00:00.000Z");
    expect(nyDate.toISOString()).toBe("2026-12-04T00:00:00.000Z");
  });
});
