import { ACTIVE_TICKET_LIMIT_MESSAGE, JoinQueueErrorCodeSchema, type JoinQueueRequest } from "@qm/shared";
import { refusalMessage, type ApiRefusal } from "../api/qmApi";
import { alertMessageName, type AlertChannel } from "./alertCopy";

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
 * What to show for a refused join, from the API's refusal. Holding the most tickets allowed
 * (QM-74) is shown beside the clinic's Join button (`atClinic`) in the shared wording; any other
 * refusal shows the server's message in the screen's error box.
 */
export function joinFailure(
  refusal: Pick<ApiRefusal, "code" | "message">,
  fallback: string,
): { message: string; atClinic: boolean; toProfile?: true } {
  if (refusal.code === JoinQueueErrorCodeSchema.enum.ACTIVE_TICKET_LIMIT) {
    return { message: ACTIVE_TICKET_LIMIT_MESSAGE, atClinic: true };
  }
  // QM-214: alerts need a verified phone, which is verified on the Profile tab: offer it.
  if (refusal.code === JoinQueueErrorCodeSchema.enum.PHONE_NOT_VERIFIED) {
    return { message: refusalMessage(refusal, fallback), atClinic: false, toProfile: true };
  }
  return { message: refusalMessage(refusal, fallback), atClinic: false };
}

/**
 * Ticket note that tells the visitor whether turn alerts are on for this entry, naming the one
 * channel they go out on (QM-222).
 */
export function alertNote(smsConsent: boolean | undefined, channel: AlertChannel): string {
  return smsConsent
    ? `We'll send ${alertMessageName(channel)} when your turn is near, and again when you're called.`
    : "Turn alerts are off for this visit. Keep this screen open to watch your place.";
}
