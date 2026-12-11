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

export type ReviewStatus = OrganizationReviewStatus | null | undefined;

/**
 * QM-135: whether visitors can see the clinic, in the banner's terms. An older API that doesn't
 * report review status is treated as approved, as the banner does.
 */
export function visitorAccess(status: ReviewStatus): "visible" | "pending" | "hidden" {
  if (status === "PENDING") return "pending";
  if (status === "REJECTED" || status === "SUSPENDED") return "hidden";
  return "visible";
}

/** Why visitors can't join yet, as a sentence ending "its queue."; null when they can. */
function cantJoinYet(status: ReviewStatus): string | null {
  const access = visitorAccess(status);
  if (access === "pending") return "Visitors can join its queue once your clinic is approved.";
  if (access === "hidden") return "Visitors can't see your clinic, so they can't join its queue.";
  return null;
}

/** Said when a location is added: visitors can join only once the clinic is approved. */
export function locationAddedNotice(name: string, status: ReviewStatus): string {
  return `${name} added. ${cantJoinYet(status) ?? "It is open, so visitors can join its queue."}`;
}

/** The Clinic tab's lead before the first location is added (QM-135). */
export function firstLocationLead(status: ReviewStatus): string {
  const start = "A location is where people queue, such as a clinic or a counter.";
  const notYet = cantJoinYet(status);
  return notYet
    ? `${start} Once it is added, you can run it from the Queue tab. ${notYet}`
    : `${start} Once it is added, visitors can join its queue and you can run it from the Queue tab.`;
}

/** QM-133: the note beside the walk-in form's alert switch while the clinic's alerts don't go out. */
export const WALK_IN_ALERTS_NOTE = "Text alerts start once your clinic is approved.";

/**
 * QM-133: the note shown beside the walk-in form's SMS and WhatsApp switch, or null when there is
 * none. A clinic visitors can't see sends no alerts (QM-81), so the note shows for a pending,
 * rejected or suspended clinic. The switch stays enabled: the visitor's consent is still recorded
 * and used for their later alerts once the clinic is approved. Until the status is read, or if it
 * can't be, the desk shows no note, as it keeps the approved wording elsewhere (QM-138).
 */
export function walkInAlertsNote(status: ReviewStatus): string | null {
  return visitorAccess(status) === "visible" ? null : WALK_IN_ALERTS_NOTE;
}
