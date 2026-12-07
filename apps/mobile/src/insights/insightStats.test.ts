import { describe, expect, it } from "vitest";
import type { InsightsSummaryDto } from "@qm/shared";
import { insightsNote, insightStats } from "./insightStats";

const summary: InsightsSummaryDto = {
  range: "7d",
  locationId: null,
  totalEntries: 20,
  totalServed: 12,
  walkInCount: 9,
  onlineCount: 11,
  noShowCount: 3,
  cancelledCount: 2,
  expiredCount: 1,
  activeCount: 2,
  noShowRate: 0.2,
  timedVisitCount: 10,
  avgWaitMinutes: 14.5,
  avgServiceMinutes: 8,
};

describe("insightStats (QM-69)", () => {
  it("labels each figure with what it counts", () => {
    expect(insightStats(summary).map((s) => `${s.value} ${s.label}`)).toEqual([
      "12 served, of 20 tokens issued",
      "14.5 min average wait, from joining to being called",
      "8 min average visit, from being called to done",
      "20.0% no-shows: 3 of the 15 served or marked no-show",
      "2 cancelled or removed",
      "1 not served before the day ended",
      "2 in the queue now",
    ]);
  });

  it("accounts for every token issued", () => {
    const counted = insightStats(summary)
      .filter((s) => ["served", "cancelled", "expired", "active"].includes(s.key))
      .reduce((sum, s) => sum + Number(s.value), summary.noShowCount);
    expect(counted).toBe(summary.totalEntries);
  });

  it("shows a dash for an average with no timed visit", () => {
    const stats = insightStats({ ...summary, avgWaitMinutes: null, avgServiceMinutes: null });
    expect(stats.find((s) => s.key === "wait")?.value).toBe("–");
    expect(stats.find((s) => s.key === "service")?.value).toBe("–");
  });

  it("shows no rate when no one has been served or marked no-show", () => {
    const waiting = { ...summary, totalServed: 0, noShowCount: 0, noShowRate: 0, activeCount: 18 };
    expect(insightStats(waiting).find((s) => s.key === "noShow")).toEqual({
      key: "noShow",
      value: "–",
      label: "no-show rate: no one served or marked no-show yet",
    });
  });

  it("says what a day is and how many served visits the averages cover", () => {
    expect(insightsNote(summary)).toBe(
      "Days are clinic days (4 am to 4 am) and include today. Averages are over the 10 of 12 served visits with a recorded call and finish time.",
    );
  });

  it("leaves out figures an older API version doesn't send", () => {
    const { avgServiceMinutes: _service, expiredCount: _expired, activeCount: _active, timedVisitCount: _timed, ...older } = summary;
    expect(insightStats(older).map((s) => s.key)).toEqual(["served", "wait", "noShow", "cancelled"]);
    expect(insightsNote(older)).toBe("Days are clinic days (4 am to 4 am) and include today.");
  });
});
