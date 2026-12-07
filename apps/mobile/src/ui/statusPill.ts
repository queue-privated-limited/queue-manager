import type { QueueStatus } from "@qm/shared";
import { colors } from "./theme";

export type PillTone = "neutral" | "live" | "active" | "done" | "danger";

export interface Pill {
  label: string;
  tone: PillTone;
  fg: string;
  bg: string;
}

const TONES: Record<PillTone, { fg: string; bg: string }> = {
  neutral: { fg: colors.ink, bg: colors.neutralWash },
  live: { fg: colors.tealText, bg: colors.tealWash },
  active: { fg: colors.amber, bg: colors.amberWash },
  done: { fg: colors.muted, bg: colors.neutralWash },
  danger: { fg: colors.rose, bg: colors.roseWash },
};

const STATUS: Record<QueueStatus, { label: string; tone: PillTone }> = {
  WAITING: { label: "Waiting", tone: "neutral" },
  NOTIFIED: { label: "Turn is near", tone: "live" },
  IN_PROGRESS: { label: "In progress", tone: "active" },
  COMPLETED: { label: "Done", tone: "done" },
  CANCELLED: { label: "Left queue", tone: "done" },
  NO_SHOW: { label: "No-show", tone: "danger" },
  EXPIRED: { label: "Not reached", tone: "done" }, // matches the visit card "Your turn wasn't reached"
};

/** Sentence-case label and accessible colours for a queue status (QM-52). */
export function statusPill(status: QueueStatus): Pill {
  const { label, tone } = STATUS[status];
  return { label, tone, ...TONES[tone] };
}
