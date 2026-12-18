export type TwilioChannel = "SMS" | "WHATSAPP";

/**
 * The Twilio account, the Restricted API Key that authenticates for it and the channel's sender, or
 * null when any of them isn't set (QM-213). The account SID goes in the URL; Basic auth is the API
 * key's SID and secret. The account's main Auth Token (`TWILIO_AUTH_TOKEN`) is never read: a key
 * limited to Messages and Verify can be revoked on its own and can't change the account.
 */
export function twilioCredentials(
  channel: TwilioChannel,
): { accountSid: string; keySid: string; keySecret: string; from: string } | null {
  const accountSid = process.env.TWILIO_ACCOUNT_SID;
  const keySid = process.env.TWILIO_API_KEY_SID;
  const keySecret = process.env.TWILIO_API_KEY_SECRET;
  const from = channel === "WHATSAPP" ? process.env.TWILIO_WHATSAPP_FROM : process.env.TWILIO_SMS_FROM;
  return accountSid && keySid && keySecret && from ? { accountSid, keySid, keySecret, from } : null;
}

/**
 * "SMS configured" (QM-212): the SMS provider would send a message rather than refuse it with
 * `SMS_PROVIDER_NOT_CONFIGURED`. That is when its credentials are set, or outside production,
 * where the provider simulates a send without them. While it is false, join and walk-in store no
 * SMS consent and `GET /auth/me` tells the app to hide its alerts switches, so consent is never
 * kept for alerts that couldn't be sent and would start once Twilio is turned on. It checks the SMS
 * channel only: each alert goes by SMS unless `TEXT_ALERT_CHANNEL=WHATSAPP` (QM-213), under the
 * same consent, and WhatsApp needs `TWILIO_WHATSAPP_FROM` and its `TWILIO_WHATSAPP_CONTENT_SID_*`
 * templates (until then the provider logs `WHATSAPP_PROVIDER_NOT_CONFIGURED`). SMS needs no
 * template SID, so none is checked.
 */
export function isSmsConfigured(): boolean {
  return twilioCredentials("SMS") !== null || process.env.NODE_ENV !== "production";
}
