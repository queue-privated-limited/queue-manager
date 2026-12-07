import type { InsightsRange, InsightsSummaryDto } from "@qm/shared";
import type { EntryType, QueueStatus } from "../../../generated/prisma/client";

export interface InsightEntryRow {
  entryType: EntryType;
  status: QueueStatus;
  createdAt: Date;
  completedAt: Date | null;
}

export function computeInsightsSummary(
  entries: InsightEntryRow[],
  range: InsightsRange,
  locationId: string | null,
): InsightsSummaryDto {
  const totalEntries = entries.length;
  let totalServed = 0;
  let walkInCount = 0;
  let onlineCount = 0;
  let noShowCount = 0;
  let cancelledCount = 0;
  let expiredCount = 0;
  let waitMinutesSum = 0;
  let waitSamples = 0;

  for (const e of entries) {
    if (e.entryType === "WALK_IN") walkInCount += 1;
    if (e.entryType === "ONLINE") onlineCount += 1;
    if (e.status === "COMPLETED") {
      totalServed += 1;
      if (e.completedAt) {
        const diffMs = Math.max(0, e.completedAt.getTime() - e.createdAt.getTime());
        waitMinutesSum += diffMs / 60_000;
        waitSamples += 1;
      }
    } else if (e.status === "NO_SHOW") {
      noShowCount += 1;
    } else if (e.status === "CANCELLED") {
      cancelledCount += 1;
    } else if (e.status === "EXPIRED") {
      // Not reached before the day ended (QM-62): its own count, never a no-show.
      expiredCount += 1;
    }
  }

  const noShowRate =
    totalEntries > 0 ? Number((noShowCount / totalEntries).toFixed(4)) : 0;
  const avgWaitMinutes =
    waitSamples > 0 ? Number((waitMinutesSum / waitSamples).toFixed(1)) : null;

  return {
    range,
    locationId,
    totalEntries,
    totalServed,
    walkInCount,
    onlineCount,
    noShowCount,
    cancelledCount,
    expiredCount,
    noShowRate,
    avgWaitMinutes,
  };
}
