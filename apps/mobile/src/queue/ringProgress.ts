import type { QueueStatus } from "@qm/shared";

/**
 * Share of the wait completed, 0 to 1, for the visitor's token ring (QM-53).
 * Measured from the first position this screen saw, since the API doesn't report how many
 * were ahead at join time. Full when it's your turn (nobody ahead) or you're being served.
 */
export function ringProgress({
  firstSeenAhead,
  aheadNow,
  status,
}: {
  firstSeenAhead: number;
  aheadNow: number;
  status: QueueStatus;
}): number {
  if (status === "IN_PROGRESS" || status === "COMPLETED" || aheadNow <= 0 || firstSeenAhead <= 0) return 1;
  const progress = (firstSeenAhead - aheadNow) / firstSeenAhead;
  return Math.min(1, Math.max(0, progress));
}
