import type { QueueStatus } from "@qm/shared";

/**
 * Which visitors just joined the desk's queue (QM-73), for the new-arrival chime. Plain module
 * so the rules can be tested.
 *
 * Only a re-read the server asked for (`cause: "event"`) can bring a new arrival. A first load,
 * a switch to another location or a catch-up re-read (`"resync"`) only sets what the desk has
 * seen: a queue that filled up while nobody was listening is not a run of chimes.
 *
 * A new arrival is a WAITING entry this desk had not seen at the same location, in the queue or
 * under "Missed today", and did not add itself (its own walk-ins). A visitor brought back from
 * "Missed today" keeps their entry id, so they are not new; nor is an entry whose status changed.
 */
export function newArrivals<T extends { id: string; status: QueueStatus }>(
  seenIds: ReadonlySet<string> | null,
  entries: ReadonlyArray<T>,
  options: { cause: "event" | "resync"; sameLocation: boolean; ownIds: ReadonlySet<string> },
): T[] {
  if (options.cause !== "event" || !options.sameLocation || !seenIds) return [];
  return entries.filter((e) => e.status === "WAITING" && !seenIds.has(e.id) && !options.ownIds.has(e.id));
}

/** How long after the desk's own walk-in settles the chime stays quiet. */
export const CHIME_QUIET_AFTER_DESK_MS = 2_000;

/**
 * True while the desk's own walk-in is in flight or has just settled. The server's event for it
 * can arrive before the walk-in's response names the new entry, so it would otherwise look like
 * a visitor joining. Other desk actions add no waiting entry, so they don't quiet the chime.
 */
export function chimeQuiet(now: number, desk: { inFlight: number; lastSettledAt: number | null }): boolean {
  if (desk.inFlight > 0) return true;
  return desk.lastSettledAt !== null && now - desk.lastSettledAt < CHIME_QUIET_AFTER_DESK_MS;
}
