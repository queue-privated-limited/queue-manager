import { describe, expect, it } from "vitest";
import { getLocationQueueDate, QUEUE_DAY_START_HOUR } from "./date";

describe("getLocationQueueDate", () => {
  it("uses the location's local date, not UTC", () => {
    // 2026-12-05 06:00 UTC is 11:30 IST (+05:30) and 01:00 in New York (still before 04:00 there).
    const utcMorning = new Date("2026-12-05T06:00:00.000Z");
    expect(getLocationQueueDate("Asia/Kolkata", utcMorning).toISOString()).toBe("2026-12-05T00:00:00.000Z");
    expect(getLocationQueueDate("America/New_York", utcMorning).toISOString()).toBe("2026-12-04T00:00:00.000Z");
  });

  // QM-62: a clinic day runs 04:00 to 04:00 local, so a clinic running late keeps its queue past midnight.
  it("keeps the previous day's queue until 04:00 local", () => {
    expect(QUEUE_DAY_START_HOUR).toBe(4);
    // 23:50 and 01:30 IST belong to the same clinic day (5 December).
    expect(getLocationQueueDate("Asia/Kolkata", new Date("2026-12-05T18:20:00.000Z")).toISOString()).toBe(
      "2026-12-05T00:00:00.000Z",
    );
    expect(getLocationQueueDate("Asia/Kolkata", new Date("2026-12-05T20:00:00.000Z")).toISOString()).toBe(
      "2026-12-05T00:00:00.000Z",
    );
    // 03:59 IST is still 5 December; 04:00 IST starts 6 December.
    expect(getLocationQueueDate("Asia/Kolkata", new Date("2026-12-05T22:29:00.000Z")).toISOString()).toBe(
      "2026-12-05T00:00:00.000Z",
    );
    expect(getLocationQueueDate("Asia/Kolkata", new Date("2026-12-05T22:30:00.000Z")).toISOString()).toBe(
      "2026-12-06T00:00:00.000Z",
    );
  });
});
