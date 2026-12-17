import {
  ALLOWED_DESK_TRANSITIONS,
  bringBackPlacement,
  isDeskReversal,
  UNDO_COMPLETE_WINDOW_MS,
  type DeskTargetStatus,
  type Placement,
} from "@qm/shared";
import type { QueueStatus } from "../../../generated/prisma/client";

// The rules themselves (allowed moves, reversals, windows) live in @qm/shared (QM-187); this
// module applies them to an entry's dates.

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
  // One definition of the window's edge: the shared rule the desk uses to offer a placement.
  if (from === "NO_SHOW" && ctx.placement === "original" && (!ctx.missedAt || bringBackPlacement(ctx.missedAt, ctx.now) === "end")) {
    return { ok: false, code: "BRING_BACK_WINDOW_PASSED" };
  }
  return { ok: true };
}
