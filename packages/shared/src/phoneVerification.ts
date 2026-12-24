import { z } from "zod";
import { normalizePhone } from "./common";

/**
 * Phone verification (QM-214, ADR-008): before any SMS alert, the visitor proves they hold the
 * account's phone by reading back a one-time code. `POST /auth/phone/verify/start` sends the code
 * and `POST /auth/phone/verify/check` takes it. The proof is used only to decide where text alerts
 * go: never to sign in, reset a password or recover an account.
 */

/** Digits in a code (the Verify service's setting). */
export const PHONE_CODE_LENGTH = 6;
/** How long a code lives. */
export const PHONE_CODE_TTL_SECONDS = 600;
/** How long the app waits before offering to resend a code; the API refuses earlier ones. */
export const PHONE_RESEND_COOLDOWN_SECONDS = 60;

const INDIAN_MOBILE = /^\+91[6-9]\d{9}$/;
const INDIAN_MOBILE_MESSAGE = "Enter an Indian mobile number";

/** An Indian mobile number, normalized to E.164 like `PhoneSchema`: the only phone that can be verified. */
export const IndianMobileSchema = z.string().transform((value, ctx) => {
  const normalized = normalizePhone(value);
  if (!normalized || !INDIAN_MOBILE.test(normalized)) {
    ctx.addIssue({ code: "custom", message: INDIAN_MOBILE_MESSAGE });
    return z.NEVER;
  }
  return normalized;
});

export const PhoneVerifyStartRequestSchema = z.object({ phone: IndianMobileSchema });
export type PhoneVerifyStartRequest = z.infer<typeof PhoneVerifyStartRequestSchema>;

/**
 * Start's only answer (202), whether a code was sent or not: it never says whether another account
 * is verifying the number or whether a budget is spent.
 */
export const PhoneVerifyStartResponseSchema = z.object({ status: z.literal("CODE_SENT_IF_ALLOWED") });
export type PhoneVerifyStartResponse = z.infer<typeof PhoneVerifyStartResponseSchema>;

/** Only the code: the phone comes from the server's pending row, never from the request. */
export const PhoneVerifyCheckRequestSchema = z.object({
  code: z.string().regex(new RegExp(`^\\d{${PHONE_CODE_LENGTH}}$`), `Enter the ${PHONE_CODE_LENGTH}-digit code`),
});
export type PhoneVerifyCheckRequest = z.infer<typeof PhoneVerifyCheckRequestSchema>;

/**
 * The refusals start and check can answer, besides authentication, validation and 429 RATE_LIMITED
 * (which carries `details: { retryAfterSeconds }`). They travel in the error envelope, whose code
 * is a plain string.
 */
export const PhoneVerifyErrorCodeSchema = z.enum([
  "PHONE_CODE_INCORRECT",
  "PHONE_CODE_EXPIRED",
  "PHONE_VERIFICATION_UNAVAILABLE",
]);
export type PhoneVerifyErrorCode = z.infer<typeof PhoneVerifyErrorCodeSchema>;

/**
 * QM-215: the desk code for a walk-in, `POST /queue/{id}/phone/verify/start` (no body; answers
 * `PhoneVerifyStartResponseSchema`) and `/check` (`PhoneVerifyCheckRequestSchema`). The phone is the
 * ticket's, never in a request or an answer. A 429's `details` add `limit`: `COOLDOWN`, `TICKET`
 * (no `retryAfterSeconds`: waiting doesn't help) or `ORGANIZATION`.
 */
export const WalkInPhoneCheckResponseSchema = z.object({
  entry: z.object({ id: z.string(), phoneConfirmed: z.literal(true) }),
});
export type WalkInPhoneCheckResponse = z.infer<typeof WalkInPhoneCheckResponseSchema>;

/**
 * The desk code's own refusals, besides `PhoneVerifyErrorCodeSchema`'s: an unknown ticket, one
 * elsewhere or an online one (404); then, all 409, a ticket no longer waiting, one whose visitor
 * agreed to no alerts, one confirmed already, and a clinic not approved yet (QM-81).
 */
export const WalkInPhoneCodeErrorCodeSchema = z.enum([
  "ENTRY_NOT_FOUND",
  "ENTRY_NOT_ACTIVE",
  "WALK_IN_ALERTS_OFF",
  "PHONE_ALREADY_CONFIRMED",
  "CLINIC_NOT_APPROVED",
]);
export type WalkInPhoneCodeErrorCode = z.infer<typeof WalkInPhoneCodeErrorCodeSchema>;
