import type { QueueStatus } from "@qm/shared";

/** How long the desk's Undo bar stays up (QM-64). */
export const UNDO_SECONDS = 10;

type DeskTarget = "WAITING" | "IN_PROGRESS" | "COMPLETED" | "NO_SHOW" | "CANCELLED";

/**
 * After a quick desk action, what Undo sends and what the bar says (QM-64). The API allows these
 * reversals only for today's queue (and reopening a completed visit only for 10 minutes).
 */
export function undoFor(
  from: QueueStatus,
  to: DeskTarget,
  tokenNumber: number,
): { target: DeskTarget; message: string } | null {
  if (to === "IN_PROGRESS" && (from === "WAITING" || from === "NOTIFIED")) {
    return { target: "WAITING", message: `Token ${tokenNumber} started.` };
  }
  if (to === "COMPLETED" && from === "IN_PROGRESS") {
    return { target: "IN_PROGRESS", message: `Token ${tokenNumber} completed.` };
  }
  if (to === "NO_SHOW" && from !== "IN_PROGRESS") {
    return { target: "WAITING", message: `Token ${tokenNumber} marked as missed.` };
  }
  // Marked missed mid-visit: undo puts them back with the provider, not back in line.
  if (to === "NO_SHOW") return { target: "IN_PROGRESS", message: `Token ${tokenNumber} marked as missed.` };
  return null;
}

/** Mirrors the API's BRING_BACK_WINDOW_MS: a no-show keeps their place for 30 minutes (QM-64). */
export const BRING_BACK_MINUTES = 30;

/**
 * How the desk can bring a missed visitor back: their original place within the grace period,
 * otherwise a new token at the end of the line, so nobody who waited meanwhile is pushed back.
 */
export function bringBackPlacement(missedAt: string, now: Date = new Date()): "original" | "end" {
  return now.getTime() - new Date(missedAt).getTime() <= BRING_BACK_MINUTES * 60_000 ? "original" : "end";
}

/**
 * Where a desk action was taken in the live list (QM-95): the row just above the acted-on row
 * (null when it was first) and the row's index, recorded when the action starts, so the Undo bar
 * can take the row's place once a refresh has moved the row out of the list.
 */
export type UndoAnchor = { afterId: string | null; index: number };

export function undoAnchor(listedIds: readonly string[], entryId: string): UndoAnchor {
  const index = listedIds.indexOf(entryId);
  if (index < 0) return { afterId: null, index: 0 };
  return { afterId: listedIds[index - 1] ?? null, index };
}

/**
 * Where the Undo bar goes in the live list (QM-95): the index, from 0 to the list's length, of
 * the row it is drawn before. It sits right below the row acted on while that row is still listed
 * (a started visit, or before the refresh lands), then in the row's place: below the row that was
 * above it, or at the top if it was first. If that neighbour has gone too, it keeps the row's old
 * position, so the bar stays near where the operator was looking.
 */
export function undoSlot(listedIds: readonly string[], entryId: string, anchor: UndoAnchor): number {
  const own = listedIds.indexOf(entryId);
  if (own >= 0) return own + 1;
  if (anchor.afterId === null) return 0;
  const above = listedIds.indexOf(anchor.afterId);
  if (above >= 0) return above + 1;
  return Math.min(anchor.index, listedIds.length);
}

/**
 * Whether the Undo bar should scroll into view now (QM-95). While the desk action that made the
 * offer is still settling, its refresh may yet move the bar (the row leaves the list), so every
 * layout reveals it. Once settled it is revealed one more time, in its final place; after that a
 * live refresh that only moves the bar does not pull the screen back. Revealing a bar that is
 * already visible does not scroll.
 */
export function revealUndoNow(settling: boolean, revealedAfterSettling: boolean): boolean {
  return settling || !revealedAfterSettling;
}
