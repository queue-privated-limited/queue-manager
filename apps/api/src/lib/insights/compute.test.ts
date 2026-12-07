import { describe, expect, it } from "vitest";
import { summarizeInsights, type InsightTotals } from "./compute";

const totals = (over: Partial<InsightTotals> = {}): InsightTotals => ({
  totalEntries: 0,
  totalServed: 0,
  walkInCount: 0,
  onlineCount: 0,
  noShowCount: 0,
  cancelledCount: 0,
  expiredCount: 0,
  activeCount: 0,
  timedVisits: 0,
  waitSeconds: 0,
  serviceSeconds: 0,
  ...over,
});

describe("summarizeInsights (QM-69)", () => {
  it("takes the no-show rate over the turns that came up, not over every entry", () => {
    // 20 tokens: 12 served, 3 no-shows, 2 cancelled, 1 expired, 2 still in the queue.
    const s = summarizeInsights(
      totals({ totalEntries: 20, totalServed: 12, noShowCount: 3, cancelledCount: 2, expiredCount: 1, activeCount: 2 }),
      "7d",
      null,
    );
    expect(s.noShowRate).toBe(0.2); // 3 of 15, not 3 of 20
    expect(s).toMatchObject({ totalEntries: 20, totalServed: 12, noShowCount: 3, cancelledCount: 2, expiredCount: 1, activeCount: 2 });
  });

  it("reports wait (join to call) and service (call to done) as separate averages", () => {
    // Three timed visits: waits of 10, 30 and 5 minutes; visits of 15, 30 and 5 minutes.
    const s = summarizeInsights(totals({ totalServed: 4, timedVisits: 3, waitSeconds: 45 * 60, serviceSeconds: 50 * 60 }), "30d", "loc_1");
    expect(s.avgWaitMinutes).toBe(15);
    expect(s.avgServiceMinutes).toBe(16.7);
    expect(s).toMatchObject({ range: "30d", locationId: "loc_1" });
  });

  it("has no averages without a timed visit, and a zero rate when no turn came up", () => {
    const s = summarizeInsights(totals({ totalEntries: 3, cancelledCount: 1, activeCount: 2 }), "7d", null);
    expect(s.avgWaitMinutes).toBeNull();
    expect(s.avgServiceMinutes).toBeNull();
    expect(s.noShowRate).toBe(0);
  });

  // QM-62: tickets the clinic didn't reach before the day ended are never no-shows.
  it("keeps expired entries out of the no-show rate", () => {
    const s = summarizeInsights(totals({ totalEntries: 4, totalServed: 1, noShowCount: 1, expiredCount: 2 }), "7d", null);
    expect(s.noShowRate).toBe(0.5);
    expect(s.expiredCount).toBe(2);
  });
});
