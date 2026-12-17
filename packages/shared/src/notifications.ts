import { z } from "zod";

export const NotificationChannelSchema = z.enum(["PUSH", "SMS", "WHATSAPP"]);
export type NotificationChannelDto = z.infer<typeof NotificationChannelSchema>;

export const NotificationStatusSchema = z.enum(["PENDING", "SENT", "FAILED"]);
export type NotificationStatusDto = z.infer<typeof NotificationStatusSchema>;

/** The turn is near ("2 ahead"), or the desk is calling the ticket now (QM-68). */
export const NotificationKindSchema = z.enum(["APPROACHING", "CALLED"]);
export type NotificationKindDto = z.infer<typeof NotificationKindSchema>;

/**
 * Why a notification failed (QM-151): a fixed set, never a provider's or an error's own text, since
 * the visitor and staff read it. The text goes nowhere; logs get fixed fields.
 * `<CHANNEL>_PROVIDER_NOT_CONFIGURED`: production has no credentials for that channel.
 * `PROVIDER_REJECTED`: the provider answered 4xx. `PROVIDER_UNAVAILABLE`: it answered 5xx or any
 * other non-2xx. `PROVIDER_TIMEOUT`: no answer within the 5s timeout. `SEND_FAILED`: anything else,
 * including a network failure (the send threw).
 */
export const NotificationErrorCodeSchema = z.enum([
  "PUSH_PROVIDER_NOT_CONFIGURED",
  "SMS_PROVIDER_NOT_CONFIGURED",
  "WHATSAPP_PROVIDER_NOT_CONFIGURED",
  "PROVIDER_REJECTED",
  "PROVIDER_UNAVAILABLE",
  "PROVIDER_TIMEOUT",
  "SEND_FAILED",
]);
export type NotificationErrorCode = z.infer<typeof NotificationErrorCodeSchema>;

export const NotificationLogDtoSchema = z.object({
  id: z.string(),
  queueEntryId: z.string(),
  channel: NotificationChannelSchema,
  kind: NotificationKindSchema,
  status: NotificationStatusSchema,
  // QM-161: no `providerMessageId`; the provider's message id isn't returned to any caller.
  /** A fixed code (QM-151); the field keeps its older name. Null for a sent message. */
  errorMessage: NotificationErrorCodeSchema.nullable(),
  createdAt: z.string().datetime(),
});
export type NotificationLogDto = z.infer<typeof NotificationLogDtoSchema>;
