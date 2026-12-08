import type { QueueStatus } from "@qm/shared";

/**
 * Which visitors just joined the desk's queue (QM-73), for the new-arrival chime. Plain module
 * so the rules can be tested.
 *
 * Only a re-read the server asked for (`cause: "event"`) can bring a new arrival. A first load,
 * a switch to another location or a catch-up re-read (`"resync"`) only sets what the desk has
 * seen: a queue that filled up while nobody was listening is not a run of chimes.
 *
 * A new arrival is a waiting entry (WAITING, or already NOTIFIED: a visitor who joins close to
 * the front is notified straight away) that this desk had not seen at the same location, in the
 * queue or under "Missed today", and did not add itself (its own walk-ins). A visitor brought
 * back from "Missed today" keeps their entry id, so they are not new; nor is an entry whose status
 * changed. An entry created before `notBefore` (ms) is not new either: it was in the queue before
 * the desk started watching, e.g. a no-show older than the 20 the missed list holds.
 */
export function newArrivals<T extends { id: string; status: QueueStatus; createdAt?: string }>(
  seenIds: ReadonlySet<string> | null,
  entries: ReadonlyArray<T>,
  options: { cause: "event" | "resync"; sameLocation: boolean; ownIds: ReadonlySet<string>; notBefore?: number },
): T[] {
  if (options.cause !== "event" || !options.sameLocation || !seenIds) return [];
  return entries.filter(
    (e) =>
      (e.status === "WAITING" || e.status === "NOTIFIED") &&
      !seenIds.has(e.id) &&
      !options.ownIds.has(e.id) &&
      !createdBefore(e.createdAt, options.notBefore),
  );
}

function createdBefore(createdAt: string | undefined, notBefore: number | undefined): boolean {
  if (notBefore === undefined || !createdAt) return false;
  const at = Date.parse(createdAt);
  return Number.isFinite(at) && at < notBefore;
}

/**
 * Why the desk re-reads its queue:
 * - `event`: the stream said this queue changed;
 * - `catchUp`: a re-read nothing announced (reconnect, back to the tab, the periodic check);
 * - `desk`: the desk's own reload after an action or a Refresh.
 */
export type ArrivalReadCause = "event" | "catchUp" | "desk";

/**
 * Margin on the start of watching for an entry's `createdAt`, which is the server's clock: a
 * device clock that runs fast must not hide a visitor who just joined.
 */
export const ARRIVAL_CLOCK_MARGIN_MS = 10 * 60_000;

/**
 * What the desk has seen, across its overlapping re-reads. Only the newest re-read lands (the
 * others are dropped), so an event is remembered until a re-read lands: a desk reload that
 * replaces the event's re-read still finds the visitor new. A catch-up re-read forgets it, since
 * what it finds may have happened while nothing was listening.
 */
export function createArrivalWatch() {
  let seen: { locationId: string; ids: Set<string>; since: number } | null = null;
  let pendingEvent = false;
  const ownIds = new Set<string>();

  return {
    /** Call when a re-read starts. */
    readStarted(cause: ArrivalReadCause) {
      if (cause === "event") pendingEvent = true;
      else if (cause === "catchUp") pendingEvent = false;
    },
    /** An entry the desk added itself (a walk-in): never a new arrival. */
    addOwn(id: string) {
      ownIds.add(id);
    },
    /** Another location, or one that may not have loaded: the next re-read starts afresh. */
    reset() {
      seen = null;
      pendingEvent = false;
    },
    /** Call with the re-read that landed; returns the visitors who just joined. */
    readLanded<T extends { id: string; status: QueueStatus; createdAt?: string }>(
      locationId: string,
      entries: ReadonlyArray<T>,
      missed: ReadonlyArray<{ id: string }>,
      now: number,
    ): T[] {
      const sameLocation = seen?.locationId === locationId;
      const arrivals = newArrivals(sameLocation ? seen!.ids : null, entries, {
        cause: pendingEvent ? "event" : "resync",
        sameLocation,
        ownIds,
        notBefore: sameLocation ? seen!.since - ARRIVAL_CLOCK_MARGIN_MS : undefined,
      });
      pendingEvent = false;
      if (!sameLocation) seen = { locationId, ids: new Set(), since: now };
      for (const e of [...entries, ...missed]) seen!.ids.add(e.id);
      return arrivals;
    },
  };
}

export type ArrivalWatch = ReturnType<typeof createArrivalWatch>;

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
