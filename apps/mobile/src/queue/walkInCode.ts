import { PHONE_CODE_LENGTH, type QueueEntryDto } from "@qm/shared";
import type { ApiRefusal } from "../api/qmApi";
import { retryAfterText } from "../profile/phoneVerify";

/**
 * The walk-in desk code (QM-215): what the desk holds and says while a visitor confirms their phone.
 * Plain module (no React Native imports) so it can be unit-tested.
 */

/** One ticket's code, kept by entry id so it survives the row moving in the list. */
export type WalkInCode = {
  /** A code was asked for, so the panel shows the code field. */
  sent: boolean;
  code: string;
  /** When another code may be asked for. */
  resendAt: number;
  busy: "send" | "check" | null;
  error: string | null;
};

export const NO_CODE: WalkInCode = { sent: false, code: "", resendAt: 0, busy: null, error: null };

export const CODE_FORMAT_ERROR = `Enter the ${PHONE_CODE_LENGTH}-digit code the visitor reads out.`;
export const CODE_OFFLINE = "No connection. Check your internet and try again.";

/** This ticket's visitor agreed to alerts and can still confirm their phone: it is waiting. */
export function needsWalkInCode(entry: Pick<QueueEntryDto, "status" | "phoneConfirmed">): boolean {
  return entry.phoneConfirmed === false && (entry.status === "WAITING" || entry.status === "NOTIFIED");
}

/** The API's own words, with the wait when waiting helps (not for a ticket out of codes). */
export function codeRefusal(refusal: Pick<ApiRefusal, "status" | "message" | "details">, fallback: string): string {
  const message = refusal.message || fallback;
  const wait = (refusal.details as { retryAfterSeconds?: unknown } | null | undefined)?.retryAfterSeconds;
  return refusal.status === 429 && typeof wait === "number" ? `${message} Try again in ${retryAfterText(refusal.details)}.` : message;
}

/** Refusals that mean the ticket changed elsewhere, so the queue on screen is out of date. */
export function ticketChanged(code: string | null): boolean {
  return code === "ENTRY_NOT_ACTIVE" || code === "PHONE_ALREADY_CONFIRMED" || code === "ENTRY_NOT_FOUND";
}
