import { describe, expect, it } from "vitest";
import { clinicReviewBanner, locationAddedNotice } from "./reviewBanner";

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
});
