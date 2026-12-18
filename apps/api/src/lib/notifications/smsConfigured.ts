import { textAlertChannel } from "./textAlertGuard";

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

/** The WhatsApp templates an alert may need (QM-129): without all three, some alert can't go out. */
const WHATSAPP_TEMPLATE_ENV = [
  "TWILIO_WHATSAPP_CONTENT_SID_APPROACHING",
  "TWILIO_WHATSAPP_CONTENT_SID_NEXT",
  "TWILIO_WHATSAPP_CONTENT_SID_CALLED",
] as const;

/**
 * "SMS configured" (QM-212): the text channel alerts use would send a message rather than refuse it
 * with `<CHANNEL>_PROVIDER_NOT_CONFIGURED`. That is when its credentials are set, or outside
 * production, where the provider simulates a send without them. While it is false, join and walk-in
 * store no SMS consent and `GET /auth/me` tells the app to hide its alerts switches, so consent is
 * never kept for alerts that couldn't be sent and would start once Twilio is turned on. The channel
 * is SMS unless `TEXT_ALERT_CHANNEL=WHATSAPP` (QM-213, one channel per alert, under the same
 * consent); WhatsApp also needs `TWILIO_WHATSAPP_FROM` and all three Content template SIDs. SMS
 * needs no template SID.
 */
export function isSmsConfigured(): boolean {
  if (process.env.NODE_ENV !== "production") return true;
  const channel = textAlertChannel();
  if (twilioCredentials(channel) === null) return false;
  return channel === "SMS" || WHATSAPP_TEMPLATE_ENV.every((name) => Boolean(process.env[name]));
}
