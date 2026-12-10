import { REVIEW_REASON_LABELS, type OrganizationReviewStatus, type ProfileDto } from "@qm/shared";
import { PRIVACY_CONTACT_EMAIL } from "../legal/privacyPolicy";

export type ReviewBanner = { tone: "info" | "error"; title: string; lines: string[] };

type ReviewFields = Partial<Pick<ProfileDto, "organizationReviewStatus" | "reviewReasonCode" | "reviewNote">>;

const CONTACT = `Questions? Email ${PRIVACY_CONTACT_EMAIL}.`;

/**
 * QM-81: what the Clinic tab says about the founder's review, or null when visitors can see the
 * clinic (approved, or an older API that doesn't report review status).
 */
export function clinicReviewBanner(profile: ReviewFields): ReviewBanner | null {
  const status = profile.organizationReviewStatus;
  if (status === "PENDING") {
    return {
      tone: "info",
      title: "Your clinic is under review; visitors can't see it yet.",
      lines: ["You can add locations, invite staff and use the desk meanwhile."],
    };
  }
  if (status !== "REJECTED" && status !== "SUSPENDED") return null;
  const why = [
    ...(profile.reviewReasonCode ? [REVIEW_REASON_LABELS[profile.reviewReasonCode]] : []),
    ...(profile.reviewNote ? [profile.reviewNote] : []),
  ];
  return {
    tone: "error",
    title:
      status === "REJECTED"
        ? "Your clinic wasn't approved, so visitors can't see it."
        : "Your clinic is suspended, so visitors can't see it.",
    lines: [...why, CONTACT],
  };
}

/** Said when a location is added: visitors can join only once the clinic is approved. */
export function locationAddedNotice(name: string, status: OrganizationReviewStatus | null | undefined): string {
  return status === undefined || status === null || status === "APPROVED"
    ? `${name} added. It is open, so visitors can join its queue.`
    : `${name} added. Visitors can join its queue once your clinic is approved.`;
}
