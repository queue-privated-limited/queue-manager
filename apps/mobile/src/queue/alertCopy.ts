import type { TextAlertChannel } from "@qm/shared";

/**
 * QM-222: the copy that names how turn alerts are sent. Alerts go out on one text channel (QM-213),
 * which GET /auth/me names in `alerts.channel`; null when the API doesn't say (an older API, or a
 * profile that can't be read), and the copy then says "text message". The privacy policy says the
 * same: one SMS per alert at launch.
 */
export type AlertChannel = TextAlertChannel | null;

const CHANNEL_NAME: Record<TextAlertChannel, string> = { SMS: "SMS", WHATSAPP: "WhatsApp" };
const MESSAGE_NAME: Record<TextAlertChannel, string> = { SMS: "an SMS", WHATSAPP: "a WhatsApp message" };

/** The channel as the copy says it after "by": "SMS", "WhatsApp", or "text message". */
export function alertChannelName(channel: AlertChannel): string {
  return channel ? CHANNEL_NAME[channel] : "text message";
}

/** One alert message: "an SMS", "a WhatsApp message", or "a text message". */
export function alertMessageName(channel: AlertChannel): string {
  return channel ? MESSAGE_NAME[channel] : "a text message";
}

/**
 * Shown under the visitor's join alerts switch, and read as its hint: on Android its label stands
 * for the whole row (QM-208).
 */
export function joinAlertsNote(channel: AlertChannel): string {
  return `By ${alertChannelName(channel)} to the phone number on your profile, for the next queue you join`;
}

/** Under a ticket's own alerts switch (QM-75), and read as its hint, as the join switch's note is. */
export function ticketAlertsNote(channel: AlertChannel): string {
  return `By ${alertChannelName(channel)} to the phone number on your profile, for this visit`;
}

/** The desk walk-in form's phone hint. */
export function walkInPhoneHint(channel: AlertChannel): string {
  return `Needed only for turn alerts by ${alertChannelName(channel)}. Indian numbers don't need +91.`;
}

/** The Profile tab's phone hint, with and without a phone saved. */
export function profilePhoneHint(hasPhone: boolean, channel: AlertChannel): string {
  const by = alertChannelName(channel);
  return hasPhone
    ? `We send turn alerts here by ${by}. Indian numbers don't need +91.`
    : `Add your phone to join queues and get turn alerts by ${by}.`;
}

/** Sign-up's phone hint: there is no profile to read the channel from yet. */
export const REGISTER_PHONE_HINT = `For turn alerts by ${alertChannelName(null)}. Indian numbers don't need +91.`;
