import { ACTIVE_TICKET_LIMIT_MESSAGE, JoinQueueErrorCodeSchema, type JoinQueueRequest } from "@qm/shared";

/** Alerts need the visitor's explicit opt-in, so the join switch starts off (QM-57). */
export const DEFAULT_ALERTS_ON = false;

/**
 * Body for POST /queue/join (QM-57). smsConsent is the visitor's own choice from the
 * "Text me when my turn is near" switch, which is off until they turn it on.
 */
export function buildJoinRequest(locationId: string, alertsOn: boolean, idempotencyKey: string): JoinQueueRequest {
  return { locationId, smsConsent: alertsOn, idempotencyKey };
}

/**
 * What to show for a refused join, from the API's error body. Holding the most tickets allowed
 * (QM-74) is shown beside the clinic's Join button (`atClinic`) in the shared wording; any other
 * refusal shows the server's message in the screen's error box.
 */
export function joinFailure(body: unknown, fallback: string): { message: string; atClinic: boolean } {
  const error = (body as { error?: { code?: unknown; message?: unknown } } | null)?.error;
  if (error?.code === JoinQueueErrorCodeSchema.enum.ACTIVE_TICKET_LIMIT) {
    return { message: ACTIVE_TICKET_LIMIT_MESSAGE, atClinic: true };
  }
  return { message: typeof error?.message === "string" && error.message ? error.message : fallback, atClinic: false };
}

/** Ticket note that tells the visitor whether turn alerts are on for this entry. */
export function alertNote(smsConsent: boolean | undefined): string {
  return smsConsent
    ? "We'll send an SMS and WhatsApp message when your turn is near, and again when you're called."
    : "Turn alerts are off for this visit. Keep this screen open to watch your place.";
}
