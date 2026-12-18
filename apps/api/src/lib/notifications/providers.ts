import type { NotificationErrorCode } from "@qm/shared";
import { httpErrorCode } from "./errorCodes";
import { isAllowedTextDestination } from "./textAlertGuard";

/** The turn is near ("2 ahead"), or the desk is calling the ticket now (QM-68). */
export type NotificationKind = "APPROACHING" | "CALLED";

/** The brand as `docs/01-product/Brand-Guide.md` spells it; it opens every SMS alert. */
export const ALERT_BRAND = "Queue Manager";

/**
 * Everything an SMS or WhatsApp alert may say (QM-129): the kind, the token and the count ahead.
 * No typed text reaches these channels. Patient and location names are typed freely by staff,
 * visitors (join copies the account name) and owners, and would let anyone send their own text,
 * such as a link, a bank's name or a phone number, from our sender. The type forbids both names.
 */
export interface TextAlertCopy {
  kind: NotificationKind;
  tokenNumber: number;
  positionAhead: number;
  patientName?: never;
  locationName?: never;
}

/** An SMS or WhatsApp alert: the fixed copy, sent to the ticket's own consented number. */
export interface TextAlert extends TextAlertCopy {
  queueEntryId: string;
  phoneNumber: string;
}

/**
 * A push alert to the ticket's own account: no patient name. The location stays, cleaned by
 * `buildPushNotification`, because push reaches only a visitor who joined that clinic's queue.
 * Accepted residual risk (QM-129, noted under ADR-007 residual 4): a location renamed after the
 * clinic's approval still appears here, to that clinic's own joined visitors only.
 */
export interface PushAlert {
  kind: NotificationKind;
  queueEntryId: string;
  tokenNumber: number;
  positionAhead: number;
  userId: string;
  locationName: string;
  patientName?: never;
}

export interface ProviderDeliveryResult {
  ok: boolean;
  providerMessageId?: string;
  /** A fixed code (QM-151): the visitor and staff read it in `GET /queue/:id/notifications`. */
  errorCode?: NotificationErrorCode;
}

export interface NotificationProviders {
  sendPush: (alert: PushAlert) => Promise<ProviderDeliveryResult>;
  sendSms: (alert: TextAlert) => Promise<ProviderDeliveryResult>;
  sendWhatsApp: (alert: TextAlert) => Promise<ProviderDeliveryResult>;
}

/**
 * The three registered texts: Indian DLT templates for SMS, Twilio Content templates for WhatsApp
 * (Production-Deployment.md, "Turn alerts"). `variables` are digit strings, in template order.
 */
type AlertTemplate =
  | { name: "APPROACHING"; variables: [token: string, ahead: string] }
  | { name: "NEXT"; variables: [token: string] }
  | { name: "CALLED"; variables: [token: string] };

/** A count as digits, or a throw: nothing but a whole number may reach a message. */
function digits(value: number, min: number): string {
  if (!Number.isSafeInteger(value) || value < min) {
    throw new Error("Alert counts must be whole numbers");
  }
  return String(value);
}

function alertTemplate(copy: TextAlertCopy): AlertTemplate {
  const token = digits(copy.tokenNumber, 1);
  if (copy.kind === "CALLED") return { name: "CALLED", variables: [token] };
  const ahead = digits(copy.positionAhead, 0);
  return ahead === "0" ? { name: "NEXT", variables: [token] } : { name: "APPROACHING", variables: [token, ahead] };
}

/** The sentence after the opening "Queue Manager: " (SMS) or "<location>: " (push). */
function alertSentence(template: AlertTemplate): string {
  switch (template.name) {
    case "APPROACHING":
      return `token ${template.variables[0]}, your turn is near (${template.variables[1]} ahead). Please head back to the counter.`;
    case "NEXT":
      return `token ${template.variables[0]} is next. Please go to the counter.`;
    case "CALLED":
      return `token ${template.variables[0]}, it's your turn now. Please go to the counter.`;
  }
}

/** GSM-7 characters only, so the text fits one 160-character segment and holds no look-alikes. */
const TEXT_ALERT_PATTERN = /^[A-Za-z0-9 .,:()'#]+$/;

/** The SMS body (QM-129): fixed GSM-7 copy in one segment; only the token and the count ahead vary. */
export function buildTextAlertBody(copy: TextAlertCopy): string {
  const body = `${ALERT_BRAND}: ${alertSentence(alertTemplate(copy))}`;
  if (body.length > 160 || !TEXT_ALERT_PATTERN.test(body)) {
    throw new Error("Alert text is outside the fixed copy");
  }
  return body;
}

const PUSH_LOCATION_MAX = 60;

/**
 * The location as a push shows it: control and format characters (`\p{Cc}\p{Cf}`: line breaks,
 * bidi overrides, zero-width characters) and line and paragraph separators removed, runs of spaces
 * made one, then at most 60 characters (code points, so a pair is never split). The app's name when
 * nothing is left.
 */
function pushLocationLabel(name: string): string {
  const cleaned = name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "").replace(/\s+/gu, " ").trim();
  return Array.from(cleaned).slice(0, PUSH_LOCATION_MAX).join("").trim() || ALERT_BRAND;
}

/** The push title, fixed apart from the token, and body: the SMS sentence after the location. */
export function buildPushNotification(alert: PushAlert): { title: string; body: string } {
  const template = alertTemplate({ kind: alert.kind, tokenNumber: alert.tokenNumber, positionAhead: alert.positionAhead });
  const token = template.variables[0];
  return {
    title: alert.kind === "CALLED" ? `Token #${token}: it's your turn` : `Token #${token} approaching`,
    body: `${pushLocationLabel(alert.locationName)}: ${alertSentence(template)}`,
  };
}

/** The env var holding each WhatsApp template's Twilio Content SID (`HX...`). */
const WHATSAPP_CONTENT_SID_ENV: Record<AlertTemplate["name"], string> = {
  APPROACHING: "TWILIO_WHATSAPP_CONTENT_SID_APPROACHING",
  NEXT: "TWILIO_WHATSAPP_CONTENT_SID_NEXT",
  CALLED: "TWILIO_WHATSAPP_CONTENT_SID_CALLED",
};

/**
 * The message fields after To and From. SMS: the fixed body. WhatsApp: an approved template and its
 * digit-only variables, never a Body (WhatsApp accepts a business-initiated message only as a
 * template). Null when the template's SID isn't set: there is no free-text fallback.
 */
function messageContent(channel: "SMS" | "WHATSAPP", alert: TextAlert): Record<string, string> | null {
  if (channel === "SMS") return { Body: buildTextAlertBody(alert) };
  const template = alertTemplate(alert);
  const envName = WHATSAPP_CONTENT_SID_ENV[template.name];
  const contentSid = process.env[envName];
  if (!contentSid) {
    console.warn(`[notifications] WHATSAPP not sent: ${envName} is not set`);
    return null;
  }
  const variables = Object.fromEntries(template.variables.map((value, i) => [String(i + 1), value]));
  return { ContentSid: contentSid, ContentVariables: JSON.stringify(variables) };
}

/**
 * The Twilio account, the Restricted API Key that authenticates for it and the channel's sender, or
 * null when any is unset (QM-213). The account SID goes in the URL; Basic auth is the API key's SID
 * and secret. The account's main Auth Token is never read: a Restricted Key limited to Messages and
 * Verify can be revoked alone and can't change the account.
 */
export function twilioCredentials(
  channel: "SMS" | "WHATSAPP",
): { accountSid: string; keySid: string; keySecret: string; from: string } | null {
  const accountSid = process.env.TWILIO_ACCOUNT_SID;
  const keySid = process.env.TWILIO_API_KEY_SID;
  const keySecret = process.env.TWILIO_API_KEY_SECRET;
  const from = channel === "WHATSAPP" ? process.env.TWILIO_WHATSAPP_FROM : process.env.TWILIO_SMS_FROM;
  return accountSid && keySid && keySecret && from ? { accountSid, keySid, keySecret, from } : null;
}

async function sendViaTwilio(channel: "SMS" | "WHATSAPP", alert: TextAlert): Promise<ProviderDeliveryResult> {
  // QM-213: the dispatcher's guard already refuses any other destination; this is the last check
  // before a number leaves the server. It throws (logged as SEND_FAILED, without the number).
  if (!isAllowedTextDestination(alert.phoneNumber)) {
    throw new Error("Text alerts go only to Indian mobile numbers");
  }
  const credentials = twilioCredentials(channel);

  if (!credentials) {
    if (process.env.NODE_ENV === "production") {
      return { ok: false, errorCode: `${channel}_PROVIDER_NOT_CONFIGURED` };
    }
    return {
      ok: true,
      providerMessageId: `dev-${channel.toLowerCase()}-${alert.queueEntryId}`,
    };
  }

  const { accountSid, keySid, keySecret, from } = credentials;
  const content = messageContent(channel, alert);
  if (!content) {
    return { ok: false, errorCode: `${channel}_PROVIDER_NOT_CONFIGURED` };
  }

  const toValue =
    channel === "WHATSAPP" ? `whatsapp:${alert.phoneNumber}` : alert.phoneNumber;
  const fromValue =
    channel === "WHATSAPP" && !from.startsWith("whatsapp:")
      ? `whatsapp:${from}`
      : from;

  const form = new URLSearchParams({
    To: toValue,
    From: fromValue,
    ...content,
  });

  const authHeader = Buffer.from(`${keySid}:${keySecret}`).toString("base64");
  const res = await fetch(
    `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Messages.json`,
    {
      method: "POST",
      headers: {
        Authorization: `Basic ${authHeader}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: form.toString(),
      signal: AbortSignal.timeout(5000),
    },
  );

  if (!res.ok) {
    console.warn(`[notifications] ${channel} provider answered HTTP ${res.status}`);
    return { ok: false, errorCode: httpErrorCode(res.status) };
  }
  const json = (await res.json()) as { sid?: string };
  return { ok: true, providerMessageId: json.sid };
}

export const defaultNotificationProviders: NotificationProviders = {
  async sendPush(alert) {
    const webhookUrl = process.env.PUSH_DISPATCH_WEBHOOK_URL;
    if (!webhookUrl) {
      if (process.env.NODE_ENV === "production") {
        return { ok: false, errorCode: "PUSH_PROVIDER_NOT_CONFIGURED" };
      }
      return {
        ok: true,
        providerMessageId: `dev-push-${alert.queueEntryId}`,
      };
    }

    const webhookSecret = process.env.PUSH_DISPATCH_WEBHOOK_SECRET;
    const res = await fetch(webhookUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(webhookSecret ? { Authorization: `Bearer ${webhookSecret}` } : {}),
      },
      body: JSON.stringify({ userId: alert.userId, ...buildPushNotification(alert) }),
      signal: AbortSignal.timeout(5000),
    });

    if (!res.ok) {
      console.warn(`[notifications] PUSH provider answered HTTP ${res.status}`);
      return { ok: false, errorCode: httpErrorCode(res.status) };
    }
    return { ok: true, providerMessageId: `push-${alert.queueEntryId}` };
  },

  sendSms(alert) {
    return sendViaTwilio("SMS", alert);
  },

  sendWhatsApp(alert) {
    return sendViaTwilio("WHATSAPP", alert);
  },
};
