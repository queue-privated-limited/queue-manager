import {
  ACTIVE_QUEUE_STATUSES,
  isDeskCall,
  isDeskReversal,
  WAITING_QUEUE_STATUSES,
  type DeskTargetStatus,
  type Placement,
  type QueueUpdateEvent,
} from "@qm/shared";
import type { PrismaClient, QueueStatus } from "../../../generated/prisma/client";
import { notifyCalledAfterResponse, notifyTurnApproachingAfterResponse } from "../notifications/after-response";
import { getLocationQueueDate } from "./date";
import { closeQueueDay } from "./dayClose";
import { publishQueueUpdate } from "./events";
import { expireStaleEntries } from "./expire";
import { lockLocationRow } from "./locks";
import { allocateQueueEntry, nextTokenNumber, type AllocateResult, type CreateQueueEntryInput } from "./token";
import { checkDeskTransition } from "./transitions";

/**
 * The queue-entry lifecycle (QM-188): joins, walk-ins, call-next, the desk's status moves, a
 * visitor's cancel and Close day go through one of these verbs. Other writers of queue entries stay
 * outside it and need none of its locks: lazy and location-delete expiry (`expire.ts`), the alert
 * dispatcher's NOTIFIED claim, account deletion and walk-in retention (`walkInRetention.ts`). Each one owns its transaction, its locks (in the one order documented
 * in `lib/queue/locks.ts`), token allocation, the transition rules, the optimistic claim that lets
 * only one concurrent writer win, the audit row, and the events that follow the commit: the live
 * update (`publishQueueUpdate`) and the alerts sent after the response. Routes keep only auth,
 * parsing and mapping a result to HTTP.
 *
 * The database keeps a visit's start time (`visitStartedAt`) itself, from a trigger (ADR-006,
 * QM-89); nothing here sets it.
 */

/** A refusal, with the HTTP status and error code its route answers with. */
export type LifecycleRefusal = {
  ok: false;
  status: 404 | 409;
  code: string;
  message: string;
  details?: unknown;
};

const refuse = (status: 404 | 409, code: string, message: string): LifecycleRefusal => ({ ok: false, status, code, message });

/** The entry columns the desk gets back after a call or a move. */
const DESK_ENTRY_SELECT = {
  id: true,
  locationId: true,
  patientName: true,
  gender: true,
  age: true,
  tokenNumber: true,
  queueDate: true,
  entryType: true,
  status: true,
  notes: true,
  notifiedAt: true,
  completedAt: true,
  createdAt: true,
} as const;

/** After a commit: tell open screens, then alert whoever's turn is now near once the response is out. */
function announce(prisma: PrismaClient, locationId: string, queueDate: Date, reason: QueueUpdateEvent["reason"]): void {
  publishQueueUpdate(locationId, reason);
  notifyTurnApproachingAfterResponse(prisma, locationId, queueDate);
}

/**
 * Join or walk-in: issue the next token at a clinic (see `allocateQueueEntry` for the rules), then
 * announce it. A replayed request changed nothing, so nothing is announced for it.
 */
export async function admitEntry(prisma: PrismaClient, input: CreateQueueEntryInput): Promise<AllocateResult> {
  const result = await allocateQueueEntry(prisma, input);
  if (result.ok && !result.replayed) {
    announce(prisma, result.entry.locationId, result.entry.queueDate, input.entryType === "WALK_IN" ? "walkin" : "joined");
  }
  return result;
}

/**
 * Call next: the lowest waiting or notified token today becomes IN_PROGRESS. Earlier days are
 * expired first (QM-62). The clinic's row lock serializes concurrent calls, and the claim only
 * succeeds while the ticket is still waiting, so two desks never call one ticket.
 */
export async function callNext(
  prisma: PrismaClient,
  location: { id: string; timezone: string },
  actorId: string,
) {
  await expireStaleEntries(prisma, location); // QM-62
  const queueDate = getLocationQueueDate(location.timezone);
  const calledAt = new Date();

  const called = await prisma.$transaction(async (tx) => {
    await lockLocationRow(tx, location.id);

    const nextEntry = await tx.queueEntry.findFirst({
      where: { locationId: location.id, queueDate, status: { in: WAITING_QUEUE_STATUSES } },
      orderBy: { tokenNumber: "asc" },
      select: { id: true, status: true },
    });
    if (!nextEntry) return refuse(404, "NO_WAITING_ENTRIES", "No waiting tokens in queue");

    const claimed = await tx.queueEntry.updateMany({
      where: { id: nextEntry.id, status: { in: WAITING_QUEUE_STATUSES } },
      // QM-68: each call gets its own time, so the visitor is signalled once per call.
      data: { status: "IN_PROGRESS", calledAt },
    });
    if (claimed.count === 0) return refuse(409, "INVALID_TRANSITION", "Next token was claimed concurrently");

    // The desk's record of who called whom. Insights doesn't read it: the database keeps the
    // visit's call time itself (visitStartedAt, QM-89).
    await tx.auditLog.create({
      data: {
        actorId,
        action: "QUEUE_CALLED_NEXT",
        entityType: "QueueEntry",
        entityId: nextEntry.id,
        metadata: { locationId: location.id, from: nextEntry.status, to: "IN_PROGRESS" },
      },
    });

    const entry = await tx.queueEntry.findUniqueOrThrow({ where: { id: nextEntry.id }, select: DESK_ENTRY_SELECT });
    return { ok: true as const, entry };
  });

  if (called.ok) {
    announce(prisma, called.entry.locationId, called.entry.queueDate, "call_next");
    // Only this request's claim made the call, so "it's your turn" goes out once for it (QM-68).
    notifyCalledAfterResponse(prisma, called.entry.id, calledAt);
  }
  return called;
}

/** What `moveEntry` needs to know about the entry; read with `findEntryToMove`. */
const MOVABLE_ENTRY_SELECT = {
  id: true,
  locationId: true,
  status: true,
  notes: true,
  completedAt: true,
  queueDate: true,
  notifiedAt: true,
  updatedAt: true,
  userId: true,
  tokenNumber: true,
  anonymizedAt: true,
} as const;

/** The entry a desk wants to move, or null when there is none. The caller checks the desk's access to its location. */
export async function findEntryToMove(prisma: PrismaClient, entryId: string) {
  return prisma.queueEntry.findUnique({ where: { id: entryId }, select: MOVABLE_ENTRY_SELECT });
}

export type MovableEntry = NonNullable<Awaited<ReturnType<typeof findEntryToMove>>>;

export interface EntryMove {
  status: DeskTargetStatus;
  notes?: string;
  /** Why the desk removed the entry; only with CANCELLED. */
  reason?: string;
  /** The status the desk last saw: a stale undo (another desk already moved it) is refused. */
  expectedStatus?: QueueStatus;
  placement?: Placement;
}

const TRANSITION_MESSAGES = {
  NOT_TODAY: "Only today's queue can be changed back",
  UNDO_WINDOW_PASSED: "This visit was completed too long ago to reopen",
  BRING_BACK_WINDOW_PASSED: "Missed too long ago to keep their place; add them to the end of the line instead",
} as const;

/**
 * Move an entry at the desk (start, complete, no-show, undo, bring back, remove; QM-64), under the
 * desk rules in `@qm/shared` (QM-187), applied by `checkDeskTransition`. The claim only succeeds while the entry still has the
 * status it was read with, so of two desks moving one entry only the first wins. Reactivating a
 * finished entry takes the clinic's row lock, like a join, and a no-show sent to the end of the
 * line gets the next token under it.
 */
export async function moveEntry(
  prisma: PrismaClient,
  existing: MovableEntry,
  location: { timezone: string },
  move: EntryMove,
  actorId: string,
) {
  if (move.expectedStatus && move.expectedStatus !== existing.status) {
    return refuse(409, "STATUS_CHANGED", "This entry was changed at another desk");
  }

  const placement = move.placement ?? "original";
  const check = checkDeskTransition(existing.status, move.status, {
    queueDate: existing.queueDate,
    locationToday: getLocationQueueDate(location.timezone),
    completedAt: existing.completedAt,
    // A NO_SHOW entry's last update is the moment it was marked missed. Any other write to a
    // NO_SHOW row would restart the bring-back window; a dedicated missedAt column is the long-term fix.
    missedAt: existing.status === "NO_SHOW" ? existing.updatedAt : null,
    placement,
    now: new Date(),
  });
  if (!check.ok) {
    return refuse(
      409,
      check.code,
      check.code === "INVALID_TRANSITION"
        ? `Cannot transition queue entry from ${existing.status} to ${move.status}`
        : TRANSITION_MESSAGES[check.code],
    );
  }

  const toEnd = placement === "end";
  // Back to waiting (undo, QM-64): someone already alerted stays NOTIFIED, so their ticket still
  // says their turn is near (the dispatcher alerts each entry only once). Sent to the end of the
  // line, they wait again from scratch and are alerted again when their new turn nears.
  const nextStatus: QueueStatus = move.status === "WAITING" && existing.notifiedAt && !toEnd ? "NOTIFIED" : move.status;
  const nextNotes = nextStatus === "COMPLETED" && move.notes !== undefined ? move.notes : existing.notes;
  // Completing stamps the time; reopening a completed visit (undo, QM-64) clears it.
  const nextCompletedAt =
    nextStatus === "COMPLETED" ? new Date() : existing.status === "COMPLETED" ? null : existing.completedAt;
  const reversal = isDeskReversal(existing.status, move.status);
  // QM-68: Start on a waiting ticket is a call; it gets its own time, so the visitor is signalled
  // once per call. The atomic claim below decides which request made it.
  const calledAt = isDeskCall(existing.status, nextStatus) ? new Date() : null;
  // Reactivating a finished entry could give a visitor two live tickets (they may have rejoined).
  const reactivating = !ACTIVE_QUEUE_STATUSES.includes(existing.status) && ACTIVE_QUEUE_STATUSES.includes(nextStatus);
  // The visitor deleted their account: their anonymized history can't become a live ticket again.
  // (An erased walk-in, QM-228, is 90 days old, so NOT_TODAY refused it above.)
  if (reactivating && existing.anonymizedAt) {
    return refuse(409, "INVALID_TRANSITION", "This visitor's account was deleted; their entry can't be reopened");
  }

  const outcome = await prisma.$transaction(async (tx) => {
    let tokenNumber: number | undefined;
    if (reactivating) {
      // Serialize with joins and token allocation.
      await lockLocationRow(tx, existing.locationId);
      if (existing.userId) {
        const other = await tx.queueEntry.findFirst({
          where: {
            id: { not: existing.id },
            locationId: existing.locationId,
            queueDate: existing.queueDate,
            userId: existing.userId,
            status: { in: ACTIVE_QUEUE_STATUSES },
          },
          select: { id: true },
        });
        if (other) return refuse(409, "ALREADY_IN_QUEUE", "This visitor already has another active ticket here today");
      }
      if (toEnd) tokenNumber = await nextTokenNumber(tx, existing.locationId, existing.queueDate);
    }

    const claimed = await tx.queueEntry.updateMany({
      where: { id: existing.id, status: existing.status },
      data: {
        status: nextStatus,
        notes: nextNotes,
        completedAt: nextCompletedAt,
        ...(calledAt ? { calledAt } : {}),
        ...(tokenNumber !== undefined ? { tokenNumber, notifiedAt: null } : {}),
      },
    });
    if (claimed.count === 0) return refuse(409, "STATUS_CHANGED", "This entry was changed at another desk");

    // The desk's record of who changed what. Insights doesn't read it: the database keeps the
    // visit's call time itself (visitStartedAt, QM-89).
    await tx.auditLog.create({
      data: {
        actorId,
        action:
          nextStatus === "CANCELLED"
            ? "QUEUE_ENTRY_REMOVED_BY_STAFF"
            : reversal
              ? "QUEUE_STATUS_REVERSED"
              : "QUEUE_STATUS_UPDATED",
        entityType: "QueueEntry",
        entityId: existing.id,
        metadata: {
          locationId: existing.locationId,
          from: existing.status,
          to: nextStatus,
          ...(nextStatus === "CANCELLED" && move.reason ? { reason: move.reason } : {}),
          ...(tokenNumber !== undefined
            ? { placement: "end", fromTokenNumber: existing.tokenNumber, tokenNumber }
            : {}),
        },
      },
    });

    const entry = await tx.queueEntry.findUniqueOrThrow({ where: { id: existing.id }, select: DESK_ENTRY_SELECT });
    return { ok: true as const, entry };
  });

  if (outcome.ok) {
    announce(prisma, outcome.entry.locationId, outcome.entry.queueDate, "status");
    if (calledAt) notifyCalledAfterResponse(prisma, outcome.entry.id, calledAt);
  }
  return outcome;
}

/**
 * A visitor cancels their own active ticket. Another visitor's entry answers exactly like an
 * unknown one, after the same single query, so a visitor can't tell which entry ids exist (QM-150).
 */
export async function cancelOwnEntry(prisma: PrismaClient, entryId: string, userId: string) {
  const existing = await prisma.queueEntry.findUnique({ where: { id: entryId } });
  if (!existing || existing.userId !== userId) {
    return refuse(404, "ENTRY_NOT_FOUND", "Queue entry not found");
  }
  if (!ACTIVE_QUEUE_STATUSES.includes(existing.status)) {
    return refuse(409, "INVALID_TRANSITION", `Cannot cancel queue entry in status ${existing.status}`);
  }

  const updated = await prisma.$transaction(async (tx) => {
    const claimed = await tx.queueEntry.updateMany({
      where: { id: entryId, userId, status: { in: ACTIVE_QUEUE_STATUSES } },
      data: { status: "CANCELLED" },
    });
    if (claimed.count === 0) return null;

    await tx.auditLog.create({
      data: { actorId: userId, action: "QUEUE_ENTRY_CANCELLED", entityType: "QueueEntry", entityId: entryId },
    });

    return tx.queueEntry.findUniqueOrThrow({
      where: { id: entryId },
      include: { location: { select: { name: true } } },
    });
  });
  if (!updated) return refuse(409, "INVALID_TRANSITION", "Queue entry is no longer active");

  announce(prisma, updated.locationId, updated.queueDate, "cancelled");
  return { ok: true as const, entry: updated };
}

/**
 * Close day (QM-67): expire earlier days first (QM-62), then end today's queue (`closeQueueDay`:
 * the waiting tickets expire and no new ones are issued until tomorrow), then announce it.
 */
export async function closeDay(prisma: PrismaClient, location: { id: string; timezone: string }, actorId: string) {
  await expireStaleEntries(prisma, location); // QM-62: earlier days first
  const closed = await closeQueueDay(prisma, location, actorId);
  publishQueueUpdate(closed.location.id, "status");
  return closed;
}
