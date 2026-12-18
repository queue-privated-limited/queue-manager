export type TwilioChannel = "SMS" | "WHATSAPP";

/** The Twilio credentials and sender for a channel, or null when any of them isn't set. */
export function twilioCredentials(channel: TwilioChannel): { sid: string; token: string; from: string } | null {
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const token = process.env.TWILIO_AUTH_TOKEN;
  const from = channel === "WHATSAPP" ? process.env.TWILIO_WHATSAPP_FROM : process.env.TWILIO_SMS_FROM;
  return sid && token && from ? { sid, token, from } : null;
}

/**
 * "SMS configured" (QM-212): the SMS provider would send a message rather than refuse it with
 * `SMS_PROVIDER_NOT_CONFIGURED`. That is when its credentials are set, or outside production,
 * where the provider simulates a send without them. While it is false, join and walk-in store no
 * SMS consent and `GET /auth/me` tells the app to hide its alerts switches, so consent is never
 * kept for alerts that couldn't be sent and would start once Twilio is turned on. It checks the SMS
 * channel only: the same consent also sends WhatsApp, which can start later under it once
 * `TWILIO_WHATSAPP_FROM` and its `TWILIO_WHATSAPP_CONTENT_SID_*` templates are set (until then the
 * provider logs `WHATSAPP_PROVIDER_NOT_CONFIGURED`). SMS needs no template SID, so none is checked.
 */
export function isSmsConfigured(): boolean {
  return twilioCredentials("SMS") !== null || process.env.NODE_ENV !== "production";
}
