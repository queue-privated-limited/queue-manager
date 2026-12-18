import { z } from "zod";
import { GenderSchema, PhoneSchema } from "./common";
import { ServiceLocationSchema } from "./locations";
import { DESK_TARGET_STATUSES, PLACEMENTS } from "./queueRules";

export const QueueStatusSchema = z.enum([
  "WAITING",
  "NOTIFIED",
  "IN_PROGRESS",
  "COMPLETED",
  "CANCELLED",
  "NO_SHOW",
  "EXPIRED", // not reached before the clinic day ended (QM-62)
]);
export type QueueStatus = z.infer<typeof QueueStatusSchema>;

export const EntryTypeSchema = z.enum(["ONLINE", "WALK_IN"]);
export type EntryType = z.infer<typeof EntryTypeSchema>;

export const QueueEntryDtoSchema = z.object({
  id: z.string(),
  locationId: z.string(),
  locationName: z.string().optional(),
  patientName: z.string(),
  gender: GenderSchema.nullable().optional(),
  age: z.number().int().nullable().optional(),
  tokenNumber: z.number().int().positive(),
  queueDate: z.string(),
  entryType: EntryTypeSchema,
  status: QueueStatusSchema,
  positionAhead: z.number().int().min(0),
  /** The visitor's own SMS/WhatsApp consent; only returned on their own entries (QM-57). */
  smsConsent: z.boolean().optional(),
  notes: z.string().nullable().optional(),
  notifiedAt: z.string().datetime().nullable().optional(),
  /** When the desk last called this ticket; a new value is a new call (QM-68). Only on /queue/my. */
  calledAt: z.string().datetime().nullable().optional(),
  completedAt: z.string().datetime().nullable().optional(),
  createdAt: z.string().datetime(),
  /** Last status change; orders visits by when they ended (QM-63). Only on /queue/my. */
  updatedAt: z.string().datetime().optional(),
});
export type QueueEntryDto = z.infer<typeof QueueEntryDtoSchema>;

/**
 * Response envelopes of the queue routes (QM-189). Join, walk-in, cancel, status and call-next
 * answer with one entry; which optional fields it carries depends on the route (see the API's
 * `toQueueEntryDto`).
 */
export const QueueEntryResponseSchema = z.object({ entry: QueueEntryDtoSchema });
export type QueueEntryResponse = z.infer<typeof QueueEntryResponseSchema>;

/** `GET /queue/my`: the visitor's latest 20 tickets, newest first. */
export const MyQueueResponseSchema = z.object({ entries: z.array(QueueEntryDtoSchema) });
export type MyQueueResponse = z.infer<typeof MyQueueResponseSchema>;

/** A no-show from today the desk can bring back (QM-64), as `GET /queue/live` lists it. */
export const MissedEntrySchema = z.object({
  id: z.string(),
  tokenNumber: z.number().int().positive(),
  patientName: z.string(),
  entryType: EntryTypeSchema,
  /** When the ticket was marked missed. */
  missedAt: z.string().datetime(),
});
export type MissedEntry = z.infer<typeof MissedEntrySchema>;

/** `GET /queue/live`: the desk's view of one location's queue today. */
export const LiveQueueResponseSchema = z.object({
  location: ServiceLocationSchema,
  queueDate: z.string(),
  /** Active entries in token order; `positionAhead` is the index. */
  entries: z.array(QueueEntryDtoSchema),
  /** Today's latest 20 no-shows, most recent first (QM-64). */
  missed: z.array(MissedEntrySchema),
  /** The server's clock when the queue was read; tells new arrivals from brought-back ones (QM-73). */
  serverTime: z.string().datetime(),
});
export type LiveQueueResponse = z.infer<typeof LiveQueueResponseSchema>;

/** `GET /queue/locations`: the locations the caller runs a desk at. */
export const StaffLocationsResponseSchema = z.object({ locations: z.array(ServiceLocationSchema) });
export type StaffLocationsResponse = z.infer<typeof StaffLocationsResponseSchema>;

export const QueueStatusUpdateRequestSchema = z
  .object({
    // WAITING undoes Start or a no-show; CANCELLED removes an entry made by mistake (QM-64).
    status: z.enum(DESK_TARGET_STATUSES),
    notes: z
      .string()
      .trim()
      .max(1000)
      .transform((v) => (v === "" ? undefined : v))
      .optional(),
    /** Why a staff member removed the entry (CANCELLED only), kept in the audit log. */
    reason: z.string().trim().max(200).optional(),
    /** The status the client last saw; a mismatch returns 409 STATUS_CHANGED (stale undo, QM-64). */
    expectedStatus: QueueStatusSchema.optional(),
    /** Bringing back a no-show: their original token, or a new one at the end of the line. */
    placement: z.enum(PLACEMENTS).optional(),
  })
  .refine((v) => v.reason === undefined || v.status === "CANCELLED", {
    message: "reason is only for removing an entry",
    path: ["reason"],
  });
export type QueueStatusUpdateRequest = z.infer<
  typeof QueueStatusUpdateRequestSchema
>;

export const CallNextRequestSchema = z.object({
  locationId: z.string().trim().min(1),
});
export type CallNextRequest = z.infer<typeof CallNextRequestSchema>;

/**
 * How many locations one visitor `GET /queue/stream` may name (QM-90): one per clinic where the
 * visitor holds a ticket or a visit ended recently. Staff streams take exactly one.
 */
export const QUEUE_STREAM_MAX_LOCATIONS = 10;

export const QueueUpdateEventSchema = z.object({
  type: z.literal("queue.updated"),
  locationId: z.string(),
  reason: z.enum(["joined", "walkin", "cancelled", "status", "call_next"]),
  timestamp: z.string().datetime(),
});
export type QueueUpdateEvent = z.infer<typeof QueueUpdateEventSchema>;

/**
 * QM-221: whether a walk-in's text alert consent is asked for and stored. False until QM-215:
 * walk-ins get no text before its desk code proves the phone staff typed is the visitor's (QM-213),
 * and consent that can't be used isn't collected (DPDP purpose limitation). While false, the desk
 * hides its walk-in alerts switch and `POST /queue/walk-in` stores `smsConsent: false` whatever it
 * is sent. QM-215 sets it to true (or removes it) when it turns walk-in texts on.
 */
export const WALK_IN_SMS_CONSENT: boolean = false;

export const WalkInRequestSchema = z
  .object({
    locationId: z.string().min(1),
    patientName: z.string().trim().min(1).max(120),
    gender: GenderSchema.optional(),
    age: z.number().int().min(0).max(130).optional(),
    /** Optional (QM-65): many walk-ins have no phone. Required only for turn alerts. */
    phoneNumber: PhoneSchema.optional(),
    smsConsent: z.boolean().default(false),
    /** One per intake submission, so a retry after a timeout returns the same token (QM-65). */
    idempotencyKey: z.string().min(8).max(128).optional(),
    /** Issue a token even if this phone already has an active token today (a shared family phone). */
    allowDuplicatePhone: z.boolean().optional(),
  })
  .refine((v) => !v.smsConsent || v.phoneNumber !== undefined, {
    message: "Add a phone number to send turn alerts",
    path: ["phoneNumber"],
  });
export type WalkInRequest = z.infer<typeof WalkInRequestSchema>;

export const JoinQueueRequestSchema = z.object({
  locationId: z.string().min(1),
  /**
   * @deprecated Ignored since QM-214 (ADR-008): the ticket takes the account's phone. Still
   * accepted so older apps' requests parse; removed once no supported app sends it.
   */
  phoneNumber: PhoneSchema.optional(),
  smsConsent: z.boolean().default(false),
  idempotencyKey: z.string().min(8).max(128),
});
export type JoinQueueRequest = z.infer<typeof JoinQueueRequestSchema>;

/**
 * QM-74: the most active tickets (waiting, turn is near or in progress) a visitor may hold at
 * once, across all clinics (owner decision, 2026-12-11). Desk walk-ins and bringing a ticket back
 * are never refused because of it.
 */
export const MAX_ACTIVE_TICKETS = 3;
export const ACTIVE_TICKET_LIMIT_MESSAGE = `You can hold up to ${MAX_ACTIVE_TICKETS} tickets at once. Leave one to join another.`;

/**
 * The error codes POST /queue/join can answer with, besides authentication, validation and
 * rate-limit errors. ACTIVE_TICKET_LIMIT (QM-74) comes with `details: { limit }`. PHONE_NOT_VERIFIED
 * (QM-214) refuses alerts until the account's phone is verified on Profile.
 */
export const JoinQueueErrorCodeSchema = z.enum([
  "PHONE_REQUIRED",
  "PHONE_INVALID",
  "LOCATION_NOT_FOUND",
  "IDEMPOTENCY_KEY_CONFLICT",
  "QUEUE_CLOSED",
  "ALREADY_IN_QUEUE",
  "ACTIVE_TICKET_LIMIT",
  // QM-214: alerts asked for while the account's phone isn't verified.
  "PHONE_NOT_VERIFIED",
]);
export type JoinQueueErrorCode = z.infer<typeof JoinQueueErrorCodeSchema>;

/**
 * `PATCH /queue/{id}/alerts` (QM-75): the visitor turns SMS turn alerts on or off for one of their
 * own active tickets. Withdrawing consent is as easy as giving it (DPDP): off always works, on only
 * while the API can send SMS (`alerts.sms` on `GET /auth/me`, QM-212). Sending what is already
 * stored changes nothing and answers the same.
 */
export const UpdateTicketAlertsRequestSchema = z.object({ smsConsent: z.boolean() });
export type UpdateTicketAlertsRequest = z.infer<typeof UpdateTicketAlertsRequestSchema>;

/** The ticket's consent as stored after the change. */
export const TicketAlertsResponseSchema = z.object({
  entry: z.object({ id: z.string(), smsConsent: z.boolean() }),
});
export type TicketAlertsResponse = z.infer<typeof TicketAlertsResponseSchema>;

/**
 * The error codes `PATCH /queue/{id}/alerts` can answer with, besides authentication, validation
 * and rate-limit errors. ENTRY_NOT_FOUND (404) also answers another visitor's ticket and a walk-in
 * (QM-150). ENTRY_NOT_ACTIVE (409): the visit has ended. SMS_NOT_CONFIGURED (409): alerts can't be
 * turned on while no SMS provider is configured. PHONE_INVALID (409): turning alerts on needs a
 * valid phone number on the profile. PHONE_NOT_VERIFIED (409, QM-223): and that phone verified on
 * Profile (ADR-008 decision 4). Turning alerts off is never refused for either. The envelope's
 * `code` is a plain string, so installed apps, which never call this route, read these as any
 * other refusal.
 */
export const TicketAlertsErrorCodeSchema = z.enum([
  "ENTRY_NOT_FOUND",
  "ENTRY_NOT_ACTIVE",
  "SMS_NOT_CONFIGURED",
  "PHONE_INVALID",
  // QM-223: alerts turned on while the account's phone isn't verified.
  "PHONE_NOT_VERIFIED",
]);
export type TicketAlertsErrorCode = z.infer<typeof TicketAlertsErrorCodeSchema>;

/** Close day and Reopen at the desk (QM-67). */
export const QueueDayRequestSchema = z.object({
  locationId: z.string().trim().min(1),
});
export type QueueDayRequest = z.infer<typeof QueueDayRequestSchema>;

/** Close day and Reopen answer with the location; Close day also says how many tickets it expired. */
export const QueueDayResponseSchema = z.object({
  location: ServiceLocationSchema,
  expired: z.number().int().min(0).optional(),
});
export type QueueDayResponse = z.infer<typeof QueueDayResponseSchema>;
