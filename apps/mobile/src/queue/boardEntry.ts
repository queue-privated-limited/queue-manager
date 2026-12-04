import type { QueueStatus } from "@qm/shared";

/**
 * Which entry the desk's board shows (QM-54). The most recently called patient: call-next
 * serves tokens in order, so the highest IN_PROGRESS token is the latest. Otherwise, the next
 * in line: the lowest WAITING/NOTIFIED token.
 */
export function boardEntry<T extends { tokenNumber: number; status: QueueStatus }>(
  entries: ReadonlyArray<T>,
): { entry: T | null; serving: boolean } {
  const byToken = (a: T, b: T) => a.tokenNumber - b.tokenNumber;
  const inProgress = entries.filter((x) => x.status === "IN_PROGRESS").sort(byToken);
  if (inProgress.length > 0) return { entry: inProgress[inProgress.length - 1]!, serving: true };
  const waiting = entries.filter((x) => x.status === "WAITING" || x.status === "NOTIFIED").sort(byToken);
  return { entry: waiting[0] ?? null, serving: false };
}
