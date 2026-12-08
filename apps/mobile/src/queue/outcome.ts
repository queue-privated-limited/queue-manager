import type { QueueEntryDto } from "@qm/shared";

const ACTIVE = new Set(["WAITING", "NOTIFIED", "IN_PROGRESS"]);
const DAY_MS = 24 * 60 * 60 * 1000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

type Visit = Pick<QueueEntryDto, "id" | "tokenNumber" | "status" | "queueDate" | "locationName" | "createdAt"> &
  Partial<Pick<QueueEntryDto, "updatedAt">>;

/** When the visit last changed: for a finished visit, when it ended. Older APIs lack updatedAt. */
export const endedAt = (v: { createdAt: string; updatedAt?: string }) => v.updatedAt ?? v.createdAt;

export type VisitOutcome = { status: QueueEntryDto["status"]; title: string; body: string; entry: Visit };

function describe(v: Visit): { title: string; body: string } | null {
  const at = v.locationName ? ` at ${v.locationName}` : "";
  switch (v.status) {
    case "COMPLETED":
      return {
        title: "Visit complete",
        body: v.locationName ? `Thanks for visiting ${v.locationName}. Token ${v.tokenNumber} was served.` : `Token ${v.tokenNumber} was served.`,
      };
    case "NO_SHOW":
      return {
        title: "You were marked as missed",
        body: `Token ${v.tokenNumber}${at} was called, but you were marked as missed. If you're still here, speak to the front desk.`,
      };
    case "CANCELLED":
      // Neutral: the visitor may have left, or the desk removed an entry made by mistake (QM-64).
      return {
        title: "Ticket cancelled",
        body: `Token ${v.tokenNumber}${at} was cancelled. If you didn't leave, speak to the front desk. You can join again whenever you're ready.`,
      };
    case "EXPIRED":
      return {
        title: "Your turn wasn't reached",
        body: `Token ${v.tokenNumber}${at} closed before you were served. Join a queue again when one is open.`,
      };
    default:
      return null;
  }
}

/**
 * A visit counts as recent when its queue date is today or yesterday by the device's UTC date:
 * close enough for the "how it ended" card, and for still listening to that clinic (QM-91).
 */
export function isRecentVisit(visit: Pick<Visit, "queueDate">, now: Date = new Date()): boolean {
  return visit.queueDate >= new Date(now.getTime() - DAY_MS).toISOString().slice(0, 10);
}

/**
 * How the visitor's latest visit ended (QM-63), for the card at the top of the Queue tab: the
 * recent visit (see isRecentVisit) that ended last, and only when they aren't in a queue.
 */
export function visitOutcome(entries: ReadonlyArray<Visit>, now: Date = new Date()): VisitOutcome | null {
  if (entries.some((e) => ACTIVE.has(e.status))) return null;
  const latest = entries
    .filter((e) => !ACTIVE.has(e.status) && isRecentVisit(e, now))
    .sort((a, b) => endedAt(b).localeCompare(endedAt(a)))[0];
  if (!latest) return null;
  const text = describe(latest);
  return text ? { status: latest.status, ...text, entry: latest } : null;
}

/** Finished visits, most recently ended first (QM-63). */
export function recentVisits<T extends Visit>(entries: ReadonlyArray<T>, limit = 5): T[] {
  return entries
    .filter((e) => !ACTIVE.has(e.status))
    .sort((a, b) => endedAt(b).localeCompare(endedAt(a)))
    .slice(0, limit);
}

/**
 * What to announce to screen readers after a refresh (QM-63). A live region that appears already
 * filled is often not read out, so the screen calls AccessibilityInfo.announceForAccessibility
 * with this instead. Being called is announced whenever a ticket becomes IN_PROGRESS (also on first
 * load); how a visit ended is announced only when a ticket seen as active has just finished.
 */
export function announcement(
  previous: ReadonlyArray<Visit>,
  next: ReadonlyArray<Visit>,
  now: Date = new Date(),
): string | null {
  const before = new Map(previous.map((e) => [e.id, e.status]));
  const called = next.find((e) => e.status === "IN_PROGRESS" && before.get(e.id) !== "IN_PROGRESS");
  if (called) return `It's your turn. Token ${called.tokenNumber}. Go to the counter now.`;
  // Brought back by the desk (QM-64), possibly with a new token at the end of the line.
  const back = next.find((e) => ACTIVE.has(e.status) && before.has(e.id) && !ACTIVE.has(before.get(e.id) ?? ""));
  if (back) return `You're back in the queue. Token ${back.tokenNumber}.`;
  const justEnded = next.some((e) => !ACTIVE.has(e.status) && ACTIVE.has(before.get(e.id) ?? ""));
  if (!justEnded) return null;
  const outcome = visitOutcome(next, now);
  return outcome ? `${outcome.title}. ${outcome.body}` : null;
}

/** "2026-12-06" to "6 Dec". Done by hand so it reads the same on every JS engine. */
export function formatVisitDate(queueDate: string): string {
  const [, month, day] = queueDate.split("-").map(Number);
  return `${day} ${MONTHS[(month ?? 1) - 1] ?? ""}`.trim();
}
