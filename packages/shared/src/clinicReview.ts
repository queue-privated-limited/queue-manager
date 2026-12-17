import { z } from "zod";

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
