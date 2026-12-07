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
