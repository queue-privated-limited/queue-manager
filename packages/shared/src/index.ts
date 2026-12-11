import { z } from "zod";

/** Core system roles from UX-flow.drawio & System-Architecture.md */
export const RoleSchema = z.enum(["USER", "OPERATOR", "SERVICE_PROVIDER"]);
export type Role = z.infer<typeof RoleSchema>;

/** Self-registrable roles (OPERATOR accounts are invite-only) */
export const SelfRegisterRoleSchema = z.enum(["USER", "SERVICE_PROVIDER"]);
export type SelfRegisterRole = z.infer<typeof SelfRegisterRoleSchema>;

export const GenderSchema = z.enum(["MALE", "FEMALE", "OTHER"]);
export type Gender = z.infer<typeof GenderSchema>;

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

const PHONE_MESSAGE = "Enter a valid phone number, e.g. 98765 43210 or +14155551234";

/**
 * Normalizes a phone number to E.164, or returns null if it isn't valid (QM-33).
 * Product decision: a 10-digit Indian mobile (6–9 first digit), written with or without
 * spaces, dashes, brackets, a leading 0 or a bare 91 prefix, gets +91 added automatically.
 * Any other number must already include "+" and its country code. +91 numbers must be valid
 * Indian mobiles (10 digits starting 6–9).
 */
export function normalizePhone(input: string): string | null {
  // "(0)" is a national trunk prefix that must not survive into E.164 (e.g. +44 (0) 20 ...).
  const compact = input.trim().replace(/\(0\)/g, "").replace(/[\s\-().]/g, "");
  const indian = /^(?:\+?91|0)?([6-9]\d{9})$/.exec(compact);
  if (indian) return `+91${indian[1]}`;
  if (!/^\+[1-9]\d{6,14}$/.test(compact) || compact.startsWith("+91")) return null;
  return compact;
}

/** Phone rule shared by registration, profile, walk-in and queue join; outputs E.164. */
export const PhoneSchema = z.string().transform((value, ctx) => {
  const normalized = normalizePhone(value);
  if (!normalized) {
    ctx.addIssue({ code: "custom", message: PHONE_MESSAGE });
    return z.NEVER;
  }
  return normalized;
});

/**
 * Passwords people choose (QM-100). Following NIST SP 800-63B: at least 8 characters, no
 * composition rules, and a refusal with a reason for passwords that are trivially guessable.
 * This check runs on the phone as well as the server, so it stays small: one repeated
 * character, a straight run of digits, letters or a keyboard row, or one of the most used
 * passwords. The API also refuses passwords that appear in known breaches (Pwned Passwords).
 */
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_TOO_SHORT_MESSAGE = "Use at least 8 characters.";
export const PASSWORD_TOO_COMMON_MESSAGE =
  "This password is too easy to guess. Try a few unrelated words, or a longer phrase.";
/** The API's answer (code PASSWORD_BREACHED) for a password found in a known data breach. */
export const PASSWORD_BREACHED_MESSAGE =
  "This password has appeared in a data breach, so it isn't safe to use. Choose a different one.";

const COMMON_PASSWORDS = new Set([
  "password", "password1", "password12", "password123", "password@123", "passw0rd", "pass@123",
  "iloveyou", "iloveyou1", "sunshine", "princess", "football", "baseball", "superman",
  "starwars", "trustno1", "whatever", "welcome1", "welcome123", "welcome@123", "letmein1",
  "admin123", "admin@123", "administrator", "qwerty123", "qwerty12", "1q2w3e4r", "1q2w3e4r5t",
  "1qaz2wsx", "zaq12wsx", "zaq1zaq1", "123qweasd", "abcd1234", "12341234", "12121212",
  "11223344", "123123123", "147258369", "123654789", "india123", "india@123", "changeme",
  "computer", "michelle", "jennifer", "1234qwer", "q1w2e3r4", "aa123456", "asdf1234",
]);

const RUNS = [
  "01234567890",
  "abcdefghijklmnopqrstuvwxyz",
  "qwertyuiop",
  "asdfghjkl",
  "zxcvbnm",
];

/** True when the whole password is one character repeated, or a run read forwards or backwards. */
function isTrivialPattern(lower: string): boolean {
  if (new Set(lower).size === 1) return true;
  return RUNS.some((run) => run.includes(lower) || [...run].reverse().join("").includes(lower));
}

/** True for a password anyone would try first (QM-100). Case does not matter. */
export function isTooCommonPassword(password: string): boolean {
  const lower = password.toLowerCase();
  return COMMON_PASSWORDS.has(lower) || isTrivialPattern(lower);
}

/** A password someone is choosing now: sign-up, reset, or an invited operator's first one. */
export const NewPasswordSchema = z
  .string()
  .min(PASSWORD_MIN_LENGTH, PASSWORD_TOO_SHORT_MESSAGE)
  .max(128)
  .refine((value) => !isTooCommonPassword(value), PASSWORD_TOO_COMMON_MESSAGE);

export const RegisterRequestSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    email: z.string().trim().email().toLowerCase(),
    password: NewPasswordSchema,
    dob: z.string().date().optional(),
    phone: PhoneSchema.optional(),
    role: SelfRegisterRoleSchema.default("USER"),
    organizationName: z.string().trim().min(2).max(120).optional(),
    category: z.string().trim().min(2).max(60).optional(),
  })
  .superRefine((data, ctx) => {
    // Queue join needs a phone (SMS/WhatsApp turn alerts), so USERs give it up front (QM-30).
    if (data.role === "USER" && !data.phone) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["phone"],
        message: "Phone number is required to join queues",
      });
    }
    if (data.role === "SERVICE_PROVIDER" && !data.organizationName) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["organizationName"],
        message: "organizationName is required for SERVICE_PROVIDER registration",
      });
    }
  });
export type RegisterRequest = z.infer<typeof RegisterRequestSchema>;

export const LoginRequestSchema = z.object({
  email: z.string().trim().email().toLowerCase(),
  password: z.string().min(1),
});
export type LoginRequest = z.infer<typeof LoginRequestSchema>;

export const RefreshRequestSchema = z.object({
  refreshToken: z.string().min(16),
});
export type RefreshRequest = z.infer<typeof RefreshRequestSchema>;

export const ForgotPasswordRequestSchema = z.object({
  email: z.string().trim().email().toLowerCase(),
});
export type ForgotPasswordRequest = z.infer<typeof ForgotPasswordRequestSchema>;

export const ResetPasswordRequestSchema = z.object({
  token: z.string().min(16),
  newPassword: NewPasswordSchema,
});
export type ResetPasswordRequest = z.infer<typeof ResetPasswordRequestSchema>;

/**
 * QM-112: sign-up does not sign in. It answers 202 with this once a confirmation link is on its
 * way to the address; the account exists only after the link is used.
 */
export const RegisterResponseSchema = z.object({
  status: z.literal("VERIFICATION_SENT"),
  email: z.string().email(),
  message: z.string(),
});
export type RegisterResponse = z.infer<typeof RegisterResponseSchema>;

/**
 * QM-112: the one-time token from a sign-up confirmation link, and the password chosen at sign-up.
 * Both are needed: the link proves the address, the password proves who signed up.
 */
export const VerifyEmailRequestSchema = z.object({
  token: z.string().min(16).max(256),
  password: z.string().min(1).max(128),
});
export type VerifyEmailRequest = z.infer<typeof VerifyEmailRequestSchema>;

/**
 * QM-112: ask for a new confirmation link. The password picks out the person's own sign-up, so
 * nobody else can send links for it.
 */
export const ResendVerificationRequestSchema = z.object({
  email: z.string().trim().email().toLowerCase(),
  password: z.string().min(1).max(128),
});
export type ResendVerificationRequest = z.infer<typeof ResendVerificationRequestSchema>;

/** QM-112: the error codes a sign-up confirmation link can answer with, besides 429. */
export const VerifyEmailErrorCodeSchema = z.enum([
  "VERIFICATION_LINK_INVALID",
  "VERIFICATION_LINK_EXPIRED",
  "VERIFICATION_LINK_USED",
  "VERIFICATION_PASSWORD_MISMATCH",
  "EMAIL_EXISTS",
]);
export type VerifyEmailErrorCode = z.infer<typeof VerifyEmailErrorCodeSchema>;

/**
 * Invite a front-desk operator to one location (QM-67). There is no temporary password: a new
 * operator gets an emailed link to set their own.
 */
export const InviteOperatorRequestSchema = z.object({
  locationId: z.string().min(1),
  name: z.string().trim().min(2).max(120),
  email: z.string().trim().email().toLowerCase(),
});
export type InviteOperatorRequest = z.infer<typeof InviteOperatorRequestSchema>;

/**
 * Where an operator's invite stands: `INVITE_PENDING` has an unused set-password link,
 * `INVITE_EXPIRED` needs a new one, `ACTIVE` has set a password.
 */
export const OperatorStatusSchema = z.enum(["ACTIVE", "INVITE_PENDING", "INVITE_EXPIRED"]);
export type OperatorStatus = z.infer<typeof OperatorStatusSchema>;

/** An operator assigned to a location, as its provider sees them (QM-67). */
export const OperatorDtoSchema = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string().email(),
  status: OperatorStatusSchema,
});
export type OperatorDto = z.infer<typeof OperatorDtoSchema>;

/**
 * What an invite did: emailed a set-password link, could not send it (the operator is added;
 * invite again to resend), or assigned someone who already has a password.
 */
export const InviteOutcomeSchema = z.enum(["INVITE_SENT", "INVITE_NOT_SENT", "ASSIGNED"]);
export type InviteOutcome = z.infer<typeof InviteOutcomeSchema>;

export const InviteOperatorResponseSchema = z.object({
  operator: OperatorDtoSchema,
  locationId: z.string(),
  outcome: InviteOutcomeSchema,
});
export type InviteOperatorResponse = z.infer<typeof InviteOperatorResponseSchema>;

export const AuthUserSchema = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string().email(),
  role: RoleSchema,
  organizationId: z.string().nullable().optional(),
});
export type AuthUser = z.infer<typeof AuthUserSchema>;

export const AuthTokensSchema = z.object({
  accessToken: z.string(),
  refreshToken: z.string(),
  expiresIn: z.number().int().positive(),
});
export type AuthTokens = z.infer<typeof AuthTokensSchema>;

export const AuthResponseSchema = z.object({
  user: AuthUserSchema,
  tokens: AuthTokensSchema,
});
export type AuthResponse = z.infer<typeof AuthResponseSchema>;

/**
 * QM-81 (ADR-007): where a clinic (organization) stands in the founder's review. Visitors see
 * only APPROVED clinics; new ones start PENDING. Only the founder's script changes it, never an
 * API route.
 */
export const OrganizationReviewStatusSchema = z.enum(["PENDING", "APPROVED", "REJECTED", "SUSPENDED"]);
export type OrganizationReviewStatus = z.infer<typeof OrganizationReviewStatusSchema>;

/** Why a clinic was rejected or suspended: a fixed list, so the audit trail holds no free text. */
export const REVIEW_REASON_CODES = [
  "NOT_A_CLINIC",
  "IMPERSONATION",
  "INCOMPLETE_DETAILS",
  "DUPLICATE",
  "POLICY_VIOLATION",
  "OTHER",
] as const;
export const ReviewReasonCodeSchema = z.enum(REVIEW_REASON_CODES);
export type ReviewReasonCode = z.infer<typeof ReviewReasonCodeSchema>;

/** What the owner reads for each reason. */
export const REVIEW_REASON_LABELS: Record<ReviewReasonCode, string> = {
  NOT_A_CLINIC: "It doesn't look like a clinic or counter that serves visitors.",
  IMPERSONATION: "It uses the name of a clinic or organization it doesn't appear to be.",
  INCOMPLETE_DETAILS: "We need more details about the clinic before it can be listed.",
  DUPLICATE: "This clinic is already listed under another account.",
  POLICY_VIOLATION: "It breaks Queue Manager's terms of use.",
  OTHER: "It couldn't be approved. Email us for details.",
};

/** The founder's optional note to the owner, stored on the clinic (never in the audit log). */
export const REVIEW_NOTE_MAX_LENGTH = 500;

/** Shown to someone registering a clinic, and in the privacy policy (QM-81). */
export const CLINIC_REVIEW_NOTICE =
  "Clinic details and the owner's email are reviewed by Queue Manager before the clinic is listed.";

/** GET/PATCH /api/v1/auth/me profile (QM-31). Only phone is self-editable. */
export const ProfileDtoSchema = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string().email(),
  role: RoleSchema,
  phone: z.string().nullable(),
  organizationId: z.string().nullable(),
  organizationName: z.string().nullable(),
  /**
   * QM-81: the review state of the caller's clinic (the owner's, or the one an operator works
   * for); null for visitors. Optional so a newer app still reads an older API's profile.
   */
  organizationReviewStatus: OrganizationReviewStatusSchema.nullable().optional(),
  /** QM-81: why the clinic was rejected or suspended. Sent to the owner only. */
  reviewReasonCode: ReviewReasonCodeSchema.nullable().optional(),
  /** QM-81: the founder's note to the owner. Sent to the owner only. */
  reviewNote: z.string().max(REVIEW_NOTE_MAX_LENGTH).nullable().optional(),
});
export type ProfileDto = z.infer<typeof ProfileDtoSchema>;

export const UpdateProfileRequestSchema = z.object({
  phone: PhoneSchema,
});
export type UpdateProfileRequest = z.infer<typeof UpdateProfileRequestSchema>;

/** Self-service account deletion (QM-50): the caller re-enters their password to confirm. */
export const DeleteAccountRequestSchema = z.object({
  password: z.string().min(1).max(200),
});
export type DeleteAccountRequest = z.infer<typeof DeleteAccountRequestSchema>;

function isValidIanaTimeZone(tz: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export const CreateLocationRequestSchema = z.object({
  name: z.string().trim().min(2).max(120),
  address: z.string().trim().min(2).max(255).optional(),
  timezone: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .refine(isValidIanaTimeZone, "Invalid IANA timezone")
    .default("Asia/Kolkata"),
  isQueueOpen: z.boolean().default(true),
  notifyThreshold: z.number().int().min(1).max(20).default(2),
});
export type CreateLocationRequest = z.infer<typeof CreateLocationRequestSchema>;

export const UpdateLocationRequestSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    address: z.string().trim().min(2).max(255).nullable().optional(),
    timezone: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .refine(isValidIanaTimeZone, "Invalid IANA timezone")
      .optional(),
    isQueueOpen: z.boolean().optional(),
    notifyThreshold: z.number().int().min(1).max(20).optional(),
  })
  .refine((data) => Object.values(data).some((v) => v !== undefined), {
    message: "At least one field must be provided for update",
  });
export type UpdateLocationRequest = z.infer<typeof UpdateLocationRequestSchema>;

export const ServiceLocationSchema = z.object({
  id: z.string(),
  organizationId: z.string(),
  name: z.string(),
  address: z.string().nullable(),
  timezone: z.string(),
  isQueueOpen: z.boolean(),
  /** Ended with "Close day" (QM-67): no joins until the location's next queue day, or a reopen. */
  closedForToday: z.boolean(),
  notifyThreshold: z.number().int(),
  createdAt: z.string().datetime(),
});
export type ServiceLocationDto = z.infer<typeof ServiceLocationSchema>;

/** Postgres refuses U+0000 in text, so it is turned away here instead of failing in the query. */
const hasNoNul = (value: string) => !value.includes("\u0000");

/** `GET /locations` paging and search bounds (QM-86). */
export const LOCATION_LIST_DEFAULT_LIMIT = 20;
export const LOCATION_LIST_MAX_LIMIT = 100;
export const LOCATION_SEARCH_MAX_LENGTH = 80;
/** Each word is one more pair of pattern matches in the query, so the count is capped too. */
export const LOCATION_SEARCH_MAX_WORDS = 8;
export const LOCATION_CURSOR_MAX_LENGTH = 1024;

/**
 * Query string of `GET /locations` (QM-86). Parse `Object.fromEntries(url.searchParams)`.
 * - `q`: words to look for in the name or address; every word must match. The words are passed
 *   on as typed: the query matches them in any letter case. More than 80 characters, or more than
 *   8 different words, is refused rather than cut short, so a result always answers all of `q`.
 * - `limit`: page size. Out-of-range or unreadable values are brought into range rather than
 *   refused, as they were before paging existed.
 * - `cursor`: `nextCursor` of the previous page, passed back unchanged.
 */
export const LocationListQuerySchema = z.object({
  q: z
    .string()
    .trim()
    .max(LOCATION_SEARCH_MAX_LENGTH)
    .refine(hasNoNul, "Must not contain a NUL character")
    .optional()
    .transform((value) => (value ? [...new Set(value.split(/\s+/))] : []))
    .refine((words) => words.length <= LOCATION_SEARCH_MAX_WORDS, `At most ${LOCATION_SEARCH_MAX_WORDS} different words`),
  limit: z
    .string()
    .optional()
    .transform((value) => {
      const parsed = value && value.trim() !== "" ? Number(value) : LOCATION_LIST_DEFAULT_LIMIT;
      if (!Number.isFinite(parsed)) return LOCATION_LIST_DEFAULT_LIMIT;
      return Math.min(Math.max(Math.trunc(parsed), 1), LOCATION_LIST_MAX_LIMIT);
    }),
  cursor: z.string().min(1).max(LOCATION_CURSOR_MAX_LENGTH).optional(),
  openOnly: z
    .string()
    .optional()
    .transform((value) => value === "true"),
  mine: z
    .string()
    .optional()
    .transform((value) => value === "true"),
  organizationId: z
    .string()
    .max(64)
    .refine(hasNoNul, "Must not contain a NUL character")
    .optional()
    .transform((value) => value || undefined),
});
export type LocationListQuery = z.infer<typeof LocationListQuerySchema>;

export const LocationListResponseSchema = z.object({
  locations: z.array(ServiceLocationSchema),
  /** True when a further page exists for the same filters. */
  hasMore: z.boolean(),
  /** Send back as `cursor` to get the next page; null on the last page. */
  nextCursor: z.string().nullable(),
});
export type LocationListResponse = z.infer<typeof LocationListResponseSchema>;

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

export const QueueStatusUpdateRequestSchema = z
  .object({
    // WAITING undoes Start or a no-show; CANCELLED removes an entry made by mistake (QM-64).
    status: z.enum(["WAITING", "IN_PROGRESS", "COMPLETED", "NO_SHOW", "CANCELLED"]),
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
    placement: z.enum(["original", "end"]).optional(),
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

export const InsightsRangeSchema = z.enum(["7d", "30d"]);
export type InsightsRange = z.infer<typeof InsightsRangeSchema>;

export const InsightsSummaryDtoSchema = z.object({
  range: InsightsRangeSchema,
  locationId: z.string().nullable(),
  /** Every token issued in the period's clinic days (04:00 to 04:00, location time; QM-69). */
  totalEntries: z.number().int().min(0),
  totalServed: z.number().int().min(0),
  walkInCount: z.number().int().min(0),
  onlineCount: z.number().int().min(0),
  noShowCount: z.number().int().min(0),
  /** Cancelled by the visitor or removed by staff. */
  cancelledCount: z.number().int().min(0),
  /** Not reached before the clinic day ended (QM-62); optional for older API versions. */
  expiredCount: z.number().int().min(0).optional(),
  /** Still waiting or being served (QM-69); optional for older API versions. */
  activeCount: z.number().int().min(0).optional(),
  /** No-shows as a share of the turns that came up (served + no-show); 0 when there are none. */
  noShowRate: z.number().min(0).max(1),
  /** Served visits with a recorded call and finish: what both averages cover (QM-69). */
  timedVisitCount: z.number().int().min(0).optional(),
  /** Joining to being called, averaged over the timed visits; null when there are none. */
  avgWaitMinutes: z.number().min(0).nullable(),
  /** Being called to completed, over the same visits (QM-69); optional for older API versions. */
  avgServiceMinutes: z.number().min(0).nullable().optional(),
});
export type InsightsSummaryDto = z.infer<typeof InsightsSummaryDtoSchema>;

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
 * rate-limit errors. ACTIVE_TICKET_LIMIT (QM-74) comes with `details: { limit }`.
 */
export const JoinQueueErrorCodeSchema = z.enum([
  "PHONE_REQUIRED",
  "PHONE_INVALID",
  "LOCATION_NOT_FOUND",
  "IDEMPOTENCY_KEY_CONFLICT",
  "QUEUE_CLOSED",
  "ALREADY_IN_QUEUE",
  "ACTIVE_TICKET_LIMIT",
]);
export type JoinQueueErrorCode = z.infer<typeof JoinQueueErrorCodeSchema>;

export const HealthResponseSchema = z.object({
  status: z.enum(["ok", "degraded"]),
  service: z.string(),
  version: z.string(),
  /** Git commit being served, from Render's RENDER_GIT_COMMIT (QM-61); absent off Render. */
  commit: z.string().optional(),
  timestamp: z.string().datetime(),
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;

export const ApiErrorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.unknown().optional(),
  }),
});
export type ApiError = z.infer<typeof ApiErrorSchema>;

/**
 * Minimum app version (QM-116). The phone app sends its version and platform on every API call;
 * the web app sends neither (it is always current). A phone app older than the API's
 * MIN_APP_VERSION gets `426` with this error code. The version is used for that check only,
 * never for access decisions.
 */
export const APP_VERSION_HEADER = "X-App-Version";
export const APP_PLATFORM_HEADER = "X-App-Platform";
export const APP_UPDATE_REQUIRED_CODE = "APP_UPDATE_REQUIRED";
/**
 * On the `426`: where "Get the latest version" leads (http(s); absent when none is configured).
 * The app decides from the status and this header alone, without reading the body (QM-118).
 */
export const APP_UPDATE_URL_HEADER = "X-App-Update-Url";
export const AppUpdateRequiredDetailsSchema = z.object({
  minVersion: z.string(),
  /** Where "Get the latest version" leads. Absent when the API has none configured. */
  updateUrl: z.string().url().optional(),
});
export type AppUpdateRequiredDetails = z.infer<typeof AppUpdateRequiredDetailsSchema>;

/** Close day and Reopen at the desk (QM-67). */
export const QueueDayRequestSchema = z.object({
  locationId: z.string().trim().min(1),
});
export type QueueDayRequest = z.infer<typeof QueueDayRequestSchema>;
