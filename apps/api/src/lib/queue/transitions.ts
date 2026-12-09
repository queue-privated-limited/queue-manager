import type { QueueStatus } from "../../../generated/prisma/client";

/** Statuses the desk may set via PATCH /queue/:id/status. WAITING and CANCELLED are undo/remove (QM-64). */
export type DeskTargetStatus = "WAITING" | "IN_PROGRESS" | "COMPLETED" | "NO_SHOW" | "CANCELLED";

/** Where a returning no-show goes: their original token, or a new token at the end of the line. */
export type Placement = "original" | "end";

/** A completed visit can be reopened for this long, so finished history can't be rewritten later. */
export const UNDO_COMPLETE_WINDOW_MS = 10 * 60_000;

/**
 * A no-show can get their original place back for this long after being marked missed (a mis-tap,
 * a restroom trip). After that they join the end of the line, so nobody who waited meanwhile is
 * pushed back (QM-64, product decision 2026-12-07).
 */
export const BRING_BACK_WINDOW_MS = 30 * 60_000;

export const ALLOWED_DESK_TRANSITIONS: Record<QueueStatus, DeskTargetStatus[]> = {
  WAITING: ["IN_PROGRESS", "NO_SHOW", "CANCELLED"],
  NOTIFIED: ["IN_PROGRESS", "NO_SHOW", "CANCELLED"],
  // WAITING: undo a mis-tapped Start. CANCELLED: remove an entry made by mistake.
  IN_PROGRESS: ["COMPLETED", "NO_SHOW", "WAITING", "CANCELLED"],
  // Undo a mis-tapped Complete (time-limited, below).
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
  return to === "IN_PROGRESS" && (from === "WAITING" || from === "NOTIFIED");
}

export type DeskTransitionCheck =
  | { ok: true }
  | { ok: false; code: "INVALID_TRANSITION" | "NOT_TODAY" | "UNDO_WINDOW_PASSED" | "BRING_BACK_WINDOW_PASSED" };

export function checkDeskTransition(
  from: QueueStatus,
  to: DeskTargetStatus,
  ctx: {
    queueDate: Date;
    locationToday: Date;
    completedAt: Date | null;
    /** When the entry became NO_SHOW (its last update), for the bring-back window. */
    missedAt: Date | null;
    placement: Placement;
    now: Date;
  },
): DeskTransitionCheck {
  if (!ALLOWED_DESK_TRANSITIONS[from].includes(to)) return { ok: false, code: "INVALID_TRANSITION" };
  // "End of the line" only applies to bringing a no-show back.
  if (ctx.placement === "end" && !(from === "NO_SHOW" && to === "WAITING")) return { ok: false, code: "INVALID_TRANSITION" };
  if (!isDeskReversal(from, to)) return { ok: true };

  if (ctx.queueDate.getTime() !== ctx.locationToday.getTime()) return { ok: false, code: "NOT_TODAY" };
  const age = (at: Date | null) => (at ? ctx.now.getTime() - at.getTime() : Infinity);
  if (from === "COMPLETED" && age(ctx.completedAt) > UNDO_COMPLETE_WINDOW_MS) {
    return { ok: false, code: "UNDO_WINDOW_PASSED" };
  }
  if (from === "NO_SHOW" && ctx.placement === "original" && age(ctx.missedAt) > BRING_BACK_WINDOW_MS) {
    return { ok: false, code: "BRING_BACK_WINDOW_PASSED" };
  }
  return { ok: true };
}
