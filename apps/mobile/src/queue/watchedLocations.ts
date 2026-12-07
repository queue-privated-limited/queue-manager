import { QUEUE_STREAM_MAX_LOCATIONS, type QueueEntryDto } from "@qm/shared";
import type { LiveRefresh } from "./liveSync";
import { endedAt, isRecentVisit } from "./outcome";

type Ticket = Pick<QueueEntryDto, "locationId" | "status" | "queueDate" | "createdAt"> &
  Partial<Pick<QueueEntryDto, "updatedAt">>;

const ACTIVE = new Set(["WAITING", "NOTIFIED", "IN_PROGRESS"]);

/**
 * The clinics whose queue changes can change what the visitor sees, so the ones the live stream
 * listens to:
 * - every clinic they hold an active ticket at (QM-90: not only the newest ticket's);
 * - every clinic where a recent visit ended, because the desk can undo that: bring back a
 *   no-show, reopen a completed visit (QM-91).
 *
 * Sorted, so the same set always reads the same and the stream is reopened only when it changes.
 * Capped at what one stream may name: active tickets first, then the latest endings. Any clinic
 * left out is still covered by the periodic re-read of the visitor's tickets.
 */
export function watchedLocationIds(entries: ReadonlyArray<Ticket>, now: Date = new Date()): string[] {
  const active = entries.filter((e) => ACTIVE.has(e.status));
  const ended = entries
    .filter((e) => !ACTIVE.has(e.status) && isRecentVisit(e, now))
    .sort((a, b) => endedAt(b).localeCompare(endedAt(a)));
  const ids = new Set([...active, ...ended].map((e) => e.locationId));
  return [...ids].slice(0, QUEUE_STREAM_MAX_LOCATIONS).sort();
}

/**
 * Whether a live-sync refresh should also re-read the public clinic list, which every phone
 * shares one rate limit for per address (QM-102). Only a queue update at a clinic where the
 * visitor holds an active ticket does, which is what happened before QM-90. A catch-up, a
 * periodic check, and an update from a clinic listened to only because a visit ended there
 * (QM-91) do not. An update that does not say where it came from counts as the former.
 */
export function eventTouchesClinicList(
  refresh: LiveRefresh,
  entries: ReadonlyArray<Pick<Ticket, "locationId" | "status">>,
): boolean {
  if (refresh.cause !== "event") return false;
  if (refresh.locationIds.length === 0) return true;
  return entries.some((e) => ACTIVE.has(e.status) && refresh.locationIds.includes(e.locationId));
}
