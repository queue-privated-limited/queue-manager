import { z } from "zod";
import { OrganizationReviewStatusSchema, REVIEW_NOTE_MAX_LENGTH, ReviewReasonCodeSchema } from "./clinicReview";
import { PhoneSchema } from "./common";

/** Core system roles from UX-flow.drawio & System-Architecture.md */
export const RoleSchema = z.enum(["USER", "OPERATOR", "SERVICE_PROVIDER"]);
export type Role = z.infer<typeof RoleSchema>;

/** Self-registrable roles (OPERATOR accounts are invite-only) */
export const SelfRegisterRoleSchema = z.enum(["USER", "SERVICE_PROVIDER"]);
export type SelfRegisterRole = z.infer<typeof SelfRegisterRoleSchema>;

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

/** `GET /locations/{id}/operators` (QM-189). */
export const OperatorListResponseSchema = z.object({ operators: z.array(OperatorDtoSchema) });
export type OperatorListResponse = z.infer<typeof OperatorListResponseSchema>;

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
  /**
   * QM-214: the phone was proved with a one-time code and hasn't changed since; text alerts go to it
   * only then. Optional so a newer app still reads an older API's profile; installed apps ignore it.
   */
  phoneVerified: z.boolean().optional(),
});
export type ProfileDto = z.infer<typeof ProfileDtoSchema>;

/** QM-222: the one text channel turn alerts use (QM-213: SMS unless `TEXT_ALERT_CHANNEL=WHATSAPP`). */
export const TextAlertChannelSchema = z.enum(["SMS", "WHATSAPP"]);
export type TextAlertChannel = z.infer<typeof TextAlertChannelSchema>;

/**
 * QM-212: which alerts can be turned on. `sms` is false while the API has no SMS provider
 * configured; the app then hides its alerts switches, and join and walk-in store no consent.
 * QM-222: `channel` names the one text channel alerts use, so the app's copy promises only that
 * channel. It is optional: installed apps ignore it, a newer app reads an older API without it, and
 * a channel this app doesn't know is dropped rather than failing the whole profile. Without it the
 * app says "a text message".
 */
export const AlertsAvailabilitySchema = z.object({
  sms: z.boolean(),
  channel: TextAlertChannelSchema.optional().catch(undefined),
  /**
   * QM-214: phone verification can run. The app offers its verify flow on Profile only then, and
   * otherwise saves the phone with `PATCH /auth/me` as before. Optional, like `alerts` itself.
   */
  phoneVerification: z.boolean().optional(),
  /**
   * QM-215: walk-in alerts can run (a text and the desk code can both be sent). The desk asks a
   * walk-in for consent only then. Optional: installed apps ignore it, and without it (an older API,
   * which stores no walk-in consent) the switch stays hidden.
   */
  walkIn: z.boolean().optional(),
});
export type AlertsAvailability = z.infer<typeof AlertsAvailabilitySchema>;

/**
 * `GET` and `PATCH /auth/me` (QM-189). `alerts` (QM-212) comes with `GET` only. It is optional, so
 * a newer app still reads an older API's profile; installed apps ignore it.
 */
export const ProfileResponseSchema = z.object({ user: ProfileDtoSchema, alerts: AlertsAvailabilitySchema.optional() });
export type ProfileResponse = z.infer<typeof ProfileResponseSchema>;

export const UpdateProfileRequestSchema = z.object({
  phone: PhoneSchema,
});
export type UpdateProfileRequest = z.infer<typeof UpdateProfileRequestSchema>;

/** Self-service account deletion (QM-50): the caller re-enters their password to confirm. */
export const DeleteAccountRequestSchema = z.object({
  password: z.string().min(1).max(200),
});
export type DeleteAccountRequest = z.infer<typeof DeleteAccountRequestSchema>;
