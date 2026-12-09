import type { JoinQueueRequest } from "@qm/shared";

/** Alerts need the visitor's explicit opt-in, so the join switch starts off (QM-57). */
export const DEFAULT_ALERTS_ON = false;

/**
 * Body for POST /queue/join (QM-57). smsConsent is the visitor's own choice from the
 * "Text me when my turn is near" switch, which is off until they turn it on.
 */
export function buildJoinRequest(locationId: string, alertsOn: boolean, idempotencyKey: string): JoinQueueRequest {
  return { locationId, smsConsent: alertsOn, idempotencyKey };
}

/** Ticket note that tells the visitor whether turn alerts are on for this entry. */
export function alertNote(smsConsent: boolean | undefined): string {
  return smsConsent
    ? "We'll send an SMS and WhatsApp message when your turn is near, and again when you're called."
    : "Turn alerts are off for this visit. Keep this screen open to watch your place.";
}
