import { describe, expect, it } from "vitest";
import { computeInsightsSummary, type InsightEntryRow } from "./compute";

const row = (status: InsightEntryRow["status"]): InsightEntryRow => ({
  entryType: "ONLINE",
  status,
  createdAt: new Date("2026-12-06T04:00:00.000Z"),
  completedAt: status === "COMPLETED" ? new Date("2026-12-06T04:30:00.000Z") : null,
});

// QM-62: tickets the clinic didn't reach before the day ended are counted on their own.
describe("computeInsightsSummary", () => {
  it("counts EXPIRED separately and never as a no-show", () => {
    const s = computeInsightsSummary([row("COMPLETED"), row("NO_SHOW"), row("EXPIRED"), row("EXPIRED")], "7d", null);
    expect(s.expiredCount).toBe(2);
    expect(s.noShowCount).toBe(1);
    expect(s.totalServed).toBe(1);
  });
});
