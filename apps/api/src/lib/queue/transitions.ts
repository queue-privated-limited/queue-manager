import type { QueueStatus } from "../../../generated/prisma/client";

export type DeskTargetStatus = "IN_PROGRESS" | "COMPLETED" | "NO_SHOW";

export const ALLOWED_DESK_TRANSITIONS: Record<QueueStatus, DeskTargetStatus[]> = {
  WAITING: ["IN_PROGRESS", "NO_SHOW"],
  NOTIFIED: ["IN_PROGRESS", "NO_SHOW"],
  IN_PROGRESS: ["COMPLETED", "NO_SHOW"],
  COMPLETED: [],
  NO_SHOW: [],
  CANCELLED: [],
  EXPIRED: [],
};

export function canTransitionDeskStatus(
  from: QueueStatus,
  to: DeskTargetStatus,
): boolean {
  return ALLOWED_DESK_TRANSITIONS[from].includes(to);
}
