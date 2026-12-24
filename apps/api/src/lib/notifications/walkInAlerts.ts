import { isAllowedTextDestination } from "./textAlertGuard";
import { isSmsConfigured } from "./smsConfigured";
import { isPhoneVerificationConfigured } from "./verifyProvider";

/**
 * Walk-in text alerts can run (QM-215): a text can be sent and so can the desk code that must come
 * first. `GET /auth/me` answers it as `alerts.walkIn`, which the desk's consent switch follows. It is
 * a flag of its own because the app before QM-215 has the switch compiled off (QM-221), and an older
 * one follows `alerts.sms` but has no way to confirm a code: both keep working, and text nobody.
 */
export function walkInAlertsAvailable(): boolean {
  return isSmsConfigured() && isPhoneVerificationConfigured();
}

/** Consent worth storing for a walk-in with this phone: one that could be used (DPDP purpose limitation). */
export function walkInConsentUsable(phoneNumber: string | undefined): boolean {
  return phoneNumber !== undefined && isAllowedTextDestination(phoneNumber) && walkInAlertsAvailable();
}

/**
 * What the desk shows for a ticket: undefined unless it is a walk-in whose visitor agreed to alerts,
 * then whether a desk code confirmed its phone. Never the phone itself.
 */
export function walkInPhoneConfirmed(entry: {
  entryType: string;
  smsConsent: boolean;
  phoneVerifiedAt: Date | null;
}): boolean | undefined {
  return entry.entryType === "WALK_IN" && entry.smsConsent ? entry.phoneVerifiedAt !== null : undefined;
}
