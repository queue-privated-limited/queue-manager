import type { InsightsRange, InsightsSummaryDto } from "@qm/shared";

/** Totals for one period, as counted by `fetchInsightTotals`. */
export interface InsightTotals {
  totalEntries: number;
  totalServed: number;
  walkInCount: number;
  onlineCount: number;
  noShowCount: number;
  cancelledCount: number;
  expiredCount: number;
  activeCount: number;
  /** Served visits with a recorded call, and their summed join-to-call and call-to-done times. */
  timedVisits: number;
  waitSeconds: number;
  serviceSeconds: number;
}

export const INSIGHTS_RANGE_DAYS: Record<InsightsRange, number> = { "7d": 7, "30d": 30 };

const averageMinutes = (seconds: number, samples: number) =>
  samples > 0 ? Number((seconds / 60 / samples).toFixed(1)) : null;

/**
 * Turn a period's totals into the Insights numbers (QM-69).
 *
 * The no-show rate is no-shows over the turns that came up (served + no-show). Entries still in
 * the queue, cancelled, or never reached before the day ended had no turn to miss, so they are
 * left out of it.
 */
export function summarizeInsights(
  totals: InsightTotals,
  range: InsightsRange,
  locationId: string | null,
): InsightsSummaryDto {
  const turns = totals.totalServed + totals.noShowCount;
  return {
    range,
    locationId,
    totalEntries: totals.totalEntries,
    totalServed: totals.totalServed,
    walkInCount: totals.walkInCount,
    onlineCount: totals.onlineCount,
    noShowCount: totals.noShowCount,
    cancelledCount: totals.cancelledCount,
    expiredCount: totals.expiredCount,
    activeCount: totals.activeCount,
    noShowRate: turns > 0 ? Number((totals.noShowCount / turns).toFixed(4)) : 0,
    timedVisitCount: totals.timedVisits,
    avgWaitMinutes: averageMinutes(totals.waitSeconds, totals.timedVisits),
    avgServiceMinutes: averageMinutes(totals.serviceSeconds, totals.timedVisits),
  };
}
