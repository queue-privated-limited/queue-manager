import { z } from "zod";

export const GenderSchema = z.enum(["MALE", "FEMALE", "OTHER"]);
export type Gender = z.infer<typeof GenderSchema>;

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
