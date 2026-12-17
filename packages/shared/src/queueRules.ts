import type { QueueStatus } from "./queue";

/**
 * The queue's product rules (QM-187): which statuses count as active or waiting, which moves the
 * desk may make and which of them undo something, how long an undo or a bring-back stays open,
 * and what the desk's Undo sends. The API enforces them and the app follows them, from here only.
 */

/**
 * A ticket that still holds a place: waiting, notified or being served. Typed as a plain array so
 * Prisma's `in` filter takes it; never change it at runtime.
 */
export const ACTIVE_QUEUE_STATUSES: QueueStatus[] = ["WAITING", "NOTIFIED", "IN_PROGRESS"];

/** A ticket in line that the desk hasn't called yet. The same caveat as ACTIVE_QUEUE_STATUSES. */
export const WAITING_QUEUE_STATUSES: QueueStatus[] = ["WAITING", "NOTIFIED"];

/** Takes any string, so a status from an older or newer API is simply not active. */
export function isActiveStatus(status: string): boolean {
  return (ACTIVE_QUEUE_STATUSES as readonly string[]).includes(status);
}

export function isWaitingStatus(status: string): boolean {
  return (WAITING_QUEUE_STATUSES as readonly string[]).includes(status);
}

/** Statuses the desk may set via PATCH /queue/:id/status. WAITING and CANCELLED are undo/remove (QM-64). */
export const DESK_TARGET_STATUSES = ["WAITING", "IN_PROGRESS", "COMPLETED", "NO_SHOW", "CANCELLED"] as const;
export type DeskTargetStatus = (typeof DESK_TARGET_STATUSES)[number];

/** Where a returning no-show goes: their original token, or a new token at the end of the line. */
export const PLACEMENTS = ["original", "end"] as const;
export type Placement = (typeof PLACEMENTS)[number];

/** A completed visit can be reopened for this long, so finished history can't be rewritten later. */
export const UNDO_COMPLETE_WINDOW_MS = 10 * 60_000;

/**
 * A no-show can get their original place back for this long after being marked missed (a mis-tap,
 * a restroom trip). After that they join the end of the line, so nobody who waited meanwhile is
 * pushed back (QM-64, product decision 2026-12-07).
 */
export const BRING_BACK_WINDOW_MS = 30 * 60_000;

export const ALLOWED_DESK_TRANSITIONS: Record<QueueStatus, readonly DeskTargetStatus[]> = {
  WAITING: ["IN_PROGRESS", "NO_SHOW", "CANCELLED"],
  NOTIFIED: ["IN_PROGRESS", "NO_SHOW", "CANCELLED"],
  // WAITING: undo a mis-tapped Start. CANCELLED: remove an entry made by mistake.
  IN_PROGRESS: ["COMPLETED", "NO_SHOW", "WAITING", "CANCELLED"],
  // Undo a mis-tapped Complete (time-limited, see UNDO_COMPLETE_WINDOW_MS).
  COMPLETED: ["IN_PROGRESS"],
  // Bring back (WAITING), or undo a no-show taken mid-visit (IN_PROGRESS).
  NO_SHOW: ["WAITING", "IN_PROGRESS"],
  CANCELLED: [],
  EXPIRED: [],
};

const REVERSALS = new Set(["IN_PROGRESS>WAITING", "NO_SHOW>WAITING", "NO_SHOW>IN_PROGRESS", "COMPLETED>IN_PROGRESS"]);

/** Moves that undo or reopen something: same queue day only, audited as QUEUE_STATUS_REVERSED. */
export function isDeskReversal(from: QueueStatus, to: DeskTargetStatus): boolean {
  return REVERSALS.has(`${from}>${to}`);
}

/**
 * A move that calls the visitor (QM-68): Start on a waiting ticket. Reopening a completed visit or
 * undoing a no-show also lands on IN_PROGRESS, but the visitor is already at the counter then.
 */
export function isDeskCall(from: QueueStatus, to: QueueStatus): boolean {
  return to === "IN_PROGRESS" && isWaitingStatus(from);
}

/**
 * What the desk's Undo sends after a quick action from `from` to `to` (QM-64), or null when the
 * action offers no Undo. Each is a reversal, so the API allows it only for today's queue (and
 * reopening a completed visit only within UNDO_COMPLETE_WINDOW_MS).
 */
export function deskUndoTarget(from: QueueStatus, to: DeskTargetStatus): DeskTargetStatus | null {
  if (to === "IN_PROGRESS" && isWaitingStatus(from)) return "WAITING";
  if (to === "COMPLETED" && from === "IN_PROGRESS") return "IN_PROGRESS";
  // Marked missed mid-visit: undo puts them back with the provider, not back in line.
  if (to === "NO_SHOW") return from === "IN_PROGRESS" ? "IN_PROGRESS" : "WAITING";
  return null;
}

/**
 * How the desk can bring a missed visitor back: their original place within BRING_BACK_WINDOW_MS
 * of being marked missed, otherwise a new token at the end of the line.
 */
export function bringBackPlacement(missedAt: string | Date, now: Date = new Date()): Placement {
  return now.getTime() - new Date(missedAt).getTime() <= BRING_BACK_WINDOW_MS ? "original" : "end";
}
