import type { QueueEntryDto } from "@qm/shared";

const ACTIVE = new Set(["WAITING", "NOTIFIED", "IN_PROGRESS"]);
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * QM-62: when the clinic's day ended before a visitor's turn, their ticket is closed out (EXPIRED).
 * Explain the most recent one from yesterday or today, unless they've already joined a queue again.
 */
export function dayClosedNotice(
  entries: ReadonlyArray<Pick<QueueEntryDto, "tokenNumber" | "status" | "queueDate" | "locationName">>,
  now: Date = new Date(),
): string | null {
  if (entries.some((e) => ACTIVE.has(e.status))) return null;
  const since = new Date(now.getTime() - DAY_MS).toISOString().slice(0, 10);
  const recent = entries
    .filter((e) => e.status === "EXPIRED" && e.queueDate >= since)
    .sort((a, b) => b.queueDate.localeCompare(a.queueDate))[0];
  if (!recent) return null;
  const where = recent.locationName ? ` at ${recent.locationName}` : "";
  // Covers both a day that ended first and a location that closed for good (QM-62 review).
  return `Your token ${recent.tokenNumber}${where} closed before you were served. Join a queue again when one is open.`;
}
