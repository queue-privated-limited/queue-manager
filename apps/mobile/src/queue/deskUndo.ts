import { deskUndoTarget, isWaitingStatus, type DeskTargetStatus, type QueueStatus } from "@qm/shared";

/** How long the desk's Undo bar stays up (QM-64). */
export const UNDO_SECONDS = 10;

/** What the Undo bar says after each desk action it is offered for. */
const DONE: Partial<Record<DeskTargetStatus, string>> = {
  IN_PROGRESS: "started",
  COMPLETED: "completed",
  NO_SHOW: "marked as missed",
};

/**
 * After a quick desk action, what Undo sends (deskUndoTarget in @qm/shared) and what the bar
 * says (QM-64).
 */
export function undoFor(
  from: QueueStatus,
  to: DeskTargetStatus,
  tokenNumber: number,
): { target: DeskTargetStatus; message: string } | null {
  const target = deskUndoTarget(from, to);
  const done = DONE[to];
  // No wording, no bar: an Undo is never offered with a message that doesn't say what it undoes.
  return target && done ? { target, message: `Token ${tokenNumber} ${done}.` } : null;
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
 * The row keyboard focus goes to when the Undo bar holding it goes (QM-210): the token's own row if
 * it is listed (the undo brought it back, or a started visit stayed), otherwise the row now in its
 * place, where the bar was (see undoSlot), or the row above when the bar was last. Null when the
 * list is empty.
 */
export function rowAfterUndo(listedIds: readonly string[], entryId: string, anchor: UndoAnchor): string | null {
  if (listedIds.includes(entryId)) return entryId;
  const slot = undoSlot(listedIds, entryId, anchor);
  return listedIds[slot] ?? listedIds[slot - 1] ?? null;
}

/**
 * Whether the button that sends a desk action is still on screen once the action is done (QM-210), so
 * keyboard focus can stay on it: Start on a waiting row, Complete on a started one, No-show on any row,
 * the confirm button while Remove still asks, and Bring back while the token is listed as missed.
 */
export function actionStillShown(
  to: DeskTargetStatus,
  entryId: string,
  desk: {
    entries: readonly { id: string; status: QueueStatus }[];
    missed: readonly { id: string }[];
    confirmRemoveId: string | null;
  },
): boolean {
  if (to === "WAITING") return desk.missed.some((m) => m.id === entryId);
  if (to === "CANCELLED") return desk.confirmRemoveId === entryId;
  const row = desk.entries.find((e) => e.id === entryId);
  if (!row) return false;
  if (to === "IN_PROGRESS") return isWaitingStatus(row.status);
  if (to === "COMPLETED") return row.status === "IN_PROGRESS";
  return true;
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
