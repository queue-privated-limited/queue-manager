import type { InsightsSummaryDto } from "@qm/shared";

export type InsightStat = { key: string; value: number | string; label: string };

const minutes = (value: number | null) => (value !== null ? value : "–");

/**
 * Shown under the figures: what a "day" is, and which visits the averages cover (served visits
 * whose call and finish times are both on record).
 */
export function insightsNote(insights: InsightsSummaryDto): string {
  const days = "Days are clinic days (4 am to 4 am) and include today.";
  if (insights.timedVisitCount === undefined) return days;
  return `${days} Averages are over the ${insights.timedVisitCount} of ${insights.totalServed} served visits with a recorded call and finish time.`;
}

/**
 * The Insights figures with labels that say exactly what each one counts (QM-69). A figure the
 * API didn't send (an older API version) is left out instead of being shown as zero.
 */
export function insightStats(insights: InsightsSummaryDto): InsightStat[] {
  const turns = insights.totalServed + insights.noShowCount;
  const stats: InsightStat[] = [
    { key: "served", value: insights.totalServed, label: `served, of ${insights.totalEntries} tokens issued` },
    { key: "wait", value: minutes(insights.avgWaitMinutes), label: "min average wait, from joining to being called" },
  ];
  if (insights.avgServiceMinutes !== undefined) {
    stats.push({
      key: "service",
      value: minutes(insights.avgServiceMinutes),
      label: "min average visit, from being called to done",
    });
  }
  stats.push(
    turns > 0
      ? {
          key: "noShow",
          value: `${(insights.noShowRate * 100).toFixed(1)}%`,
          label: `no-shows: ${insights.noShowCount} of the ${turns} served or marked no-show`,
        }
      : // A rate needs someone served or marked no-show; "0.0%" would read as a perfect record.
        { key: "noShow", value: "–", label: "no-show rate: no one served or marked no-show yet" },
    { key: "cancelled", value: insights.cancelledCount, label: "cancelled or removed" },
  );
  if (insights.expiredCount !== undefined) {
    stats.push({ key: "expired", value: insights.expiredCount, label: "not served before the day ended" });
  }
  if (insights.activeCount !== undefined) {
    stats.push({ key: "active", value: insights.activeCount, label: "in the queue now" });
  }
  return stats;
}
