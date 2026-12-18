import type { NotificationErrorCode } from "@qm/shared";
import { httpErrorCode } from "./errorCodes";
import { twilioCredentials } from "./smsConfigured";

/** The turn is near ("2 ahead"), or the desk is calling the ticket now (QM-68). */
export type NotificationKind = "APPROACHING" | "CALLED";

export interface NotificationPayload {
  kind: NotificationKind;
  queueEntryId: string;
  locationName: string;
  patientName: string;
  tokenNumber: number;
  positionAhead: number;
  phoneNumber: string;
  userId: string | null;
}

export interface ProviderDeliveryResult {
  ok: boolean;
  providerMessageId?: string;
  /** A fixed code (QM-151): the visitor and staff read it in `GET /queue/:id/notifications`. */
  errorCode?: NotificationErrorCode;
}

export interface NotificationProviders {
  sendPush: (payload: NotificationPayload) => Promise<ProviderDeliveryResult>;
  sendSms: (payload: NotificationPayload) => Promise<ProviderDeliveryResult>;
  sendWhatsApp: (payload: NotificationPayload) => Promise<ProviderDeliveryResult>;
}

export function buildTurnMessage(payload: NotificationPayload): string {
  if (payload.kind === "CALLED") {
    return `Hi ${payload.patientName}, it's your turn: token #${payload.tokenNumber} at ${payload.locationName} is being called. Please go to the counter now.`;
  }
  if (payload.positionAhead === 0) {
    return `Hi ${payload.patientName}, your token #${payload.tokenNumber} at ${payload.locationName} is next! Please proceed to the counter.`;
  }
  return `Hi ${payload.patientName}, your token #${payload.tokenNumber} at ${payload.locationName} is approaching (${payload.positionAhead} ahead).`;
}

async function sendViaTwilio(
  channel: "SMS" | "WHATSAPP",
  payload: NotificationPayload,
): Promise<ProviderDeliveryResult> {
  // QM-212: the same check as `isSmsConfigured`, which keeps consent from being stored without it.
  const credentials = twilioCredentials(channel);
  if (!credentials) {
    if (process.env.NODE_ENV === "production") {
      return { ok: false, errorCode: `${channel}_PROVIDER_NOT_CONFIGURED` };
    }
    return {
      ok: true,
      providerMessageId: `dev-${channel.toLowerCase()}-${payload.queueEntryId}`,
    };
  }
  const { sid, token, from } = credentials;

  const toValue =
    channel === "WHATSAPP" ? `whatsapp:${payload.phoneNumber}` : payload.phoneNumber;
  const fromValue =
    channel === "WHATSAPP" && !from.startsWith("whatsapp:")
      ? `whatsapp:${from}`
      : from;

  const form = new URLSearchParams({
    To: toValue,
    From: fromValue,
    Body: buildTurnMessage(payload),
  });

  const authHeader = Buffer.from(`${sid}:${token}`).toString("base64");
  const res = await fetch(
    `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`,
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
  async sendPush(payload) {
    const webhookUrl = process.env.PUSH_DISPATCH_WEBHOOK_URL;
    if (!webhookUrl) {
      if (process.env.NODE_ENV === "production") {
        return { ok: false, errorCode: "PUSH_PROVIDER_NOT_CONFIGURED" };
      }
      return {
        ok: true,
        providerMessageId: `dev-push-${payload.queueEntryId}`,
      };
    }

    const webhookSecret = process.env.PUSH_DISPATCH_WEBHOOK_SECRET;
    const res = await fetch(webhookUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(webhookSecret ? { Authorization: `Bearer ${webhookSecret}` } : {}),
      },
      body: JSON.stringify({
        userId: payload.userId,
        title:
          payload.kind === "CALLED"
            ? `Token #${payload.tokenNumber}: it's your turn`
            : `Token #${payload.tokenNumber} approaching`,
        body: buildTurnMessage(payload),
      }),
      signal: AbortSignal.timeout(5000),
    });

    if (!res.ok) {
      console.warn(`[notifications] PUSH provider answered HTTP ${res.status}`);
      return { ok: false, errorCode: httpErrorCode(res.status) };
    }
    return { ok: true, providerMessageId: `push-${payload.queueEntryId}` };
  },

  sendSms(payload) {
    return sendViaTwilio("SMS", payload);
  },

  sendWhatsApp(payload) {
    return sendViaTwilio("WHATSAPP", payload);
  },
};
