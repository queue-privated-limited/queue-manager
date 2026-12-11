import { describe, expect, it } from "vitest";
import {
  clinicReviewBanner,
  firstLocationLead,
  locationAddedNotice,
  WALK_IN_ALERTS_NOTE,
  walkInAlertsNote,
} from "./reviewBanner";

// QM-81: the Clinic tab says when visitors can't see the clinic, and why.
describe("clinicReviewBanner", () => {
  it("says a pending clinic is under review, in the words of the acceptance criteria", () => {
    expect(clinicReviewBanner({ organizationReviewStatus: "PENDING" })).toEqual({
      tone: "info",
      title: "Your clinic is under review; visitors can't see it yet.",
      lines: ["You can add locations, invite staff and use the desk meanwhile."],
    });
  });

  it("gives the reason and the founder's note for a rejected or suspended clinic", () => {
    expect(
      clinicReviewBanner({
        organizationReviewStatus: "REJECTED",
        reviewReasonCode: "IMPERSONATION",
        reviewNote: "Use your clinic's registered name.",
      }),
    ).toEqual({
      tone: "error",
      title: "Your clinic wasn't approved, so visitors can't see it.",
      lines: [
        "It uses the name of a clinic or organization it doesn't appear to be.",
        "Use your clinic's registered name.",
        "Questions? Email qprivatelimitedcompany@gmail.com.",
      ],
    });
    const suspended = clinicReviewBanner({ organizationReviewStatus: "SUSPENDED", reviewReasonCode: null, reviewNote: null });
    expect(suspended?.title).toBe("Your clinic is suspended, so visitors can't see it.");
    expect(suspended?.lines).toEqual(["Questions? Email qprivatelimitedcompany@gmail.com."]);
  });

  it("shows nothing for an approved clinic, or an API that doesn't report review status", () => {
    expect(clinicReviewBanner({ organizationReviewStatus: "APPROVED" })).toBeNull();
    expect(clinicReviewBanner({})).toBeNull();
    expect(clinicReviewBanner({ organizationReviewStatus: null })).toBeNull();
  });
});

describe("locationAddedNotice", () => {
  it("doesn't promise visitors to a clinic they can't see yet", () => {
    expect(locationAddedNotice("Main", "APPROVED")).toBe("Main added. It is open, so visitors can join its queue.");
    expect(locationAddedNotice("Main", undefined)).toBe("Main added. It is open, so visitors can join its queue.");
    expect(locationAddedNotice("Main", "PENDING")).toBe("Main added. Visitors can join its queue once your clinic is approved.");
  });

  it("says visitors can't see a rejected or suspended clinic (QM-135)", () => {
    for (const status of ["REJECTED", "SUSPENDED"] as const) {
      expect(locationAddedNotice("Main", status)).toBe("Main added. Visitors can't see your clinic, so they can't join its queue.");
    }
  });
});

// QM-135: the first-location panel follows the review status, like the banner above it.
describe("firstLocationLead", () => {
  const start = "A location is where people queue, such as a clinic or a counter.";

  it("keeps today's wording for an approved clinic or an API that doesn't report review status", () => {
    for (const status of ["APPROVED", null, undefined] as const) {
      expect(firstLocationLead(status)).toBe(
        `${start} Once it is added, visitors can join its queue and you can run it from the Queue tab.`,
      );
    }
  });

  it("says visitors can join only once the clinic is approved, or can't see it at all", () => {
    expect(firstLocationLead("PENDING")).toBe(
      `${start} Once it is added, you can run it from the Queue tab. Visitors can join its queue once your clinic is approved.`,
    );
    for (const status of ["REJECTED", "SUSPENDED"] as const) {
      expect(firstLocationLead(status)).toBe(
        `${start} Once it is added, you can run it from the Queue tab. Visitors can't see your clinic, so they can't join its queue.`,
      );
    }
  });
});

// QM-133: the walk-in form says alerts don't go out until the clinic is approved.
describe("walkInAlertsNote", () => {
  it.each(["PENDING", "REJECTED", "SUSPENDED"] as const)("shows the note for a %s clinic", (status) => {
    expect(walkInAlertsNote(status)).toBe("Text alerts start once your clinic is approved.");
    expect(walkInAlertsNote(status)).toBe(WALK_IN_ALERTS_NOTE);
  });

  it("shows no note for an approved clinic", () => {
    expect(walkInAlertsNote("APPROVED")).toBeNull();
  });

  it("shows no note while the status is loading or unknown, as the desk keeps the approved wording", () => {
    expect(walkInAlertsNote(undefined)).toBeNull();
    expect(walkInAlertsNote(null)).toBeNull();
  });
});
