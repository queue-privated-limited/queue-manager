import { describe, expect, it } from "vitest";
import {
  CLINIC_REVIEW_NOTICE,
  CreateLocationRequestSchema,
  OrganizationReviewStatusSchema,
  ProfileDtoSchema,
  REVIEW_NOTE_MAX_LENGTH,
  REVIEW_REASON_CODES,
  REVIEW_REASON_LABELS,
  RegisterRequestSchema,
  ReviewReasonCodeSchema,
  UpdateLocationRequestSchema,
} from "./index";

// QM-81: clinics are reviewed by the founder before visitors can see them.
describe("clinic review contract (QM-81)", () => {
  it("has the four review states", () => {
    expect(OrganizationReviewStatusSchema.options).toEqual(["PENDING", "APPROVED", "REJECTED", "SUSPENDED"]);
  });

  it("has a fixed list of reason codes, each with words an owner can read", () => {
    expect(REVIEW_REASON_CODES.length).toBeGreaterThan(0);
    for (const code of REVIEW_REASON_CODES) {
      expect(ReviewReasonCodeSchema.parse(code)).toBe(code);
      expect(REVIEW_REASON_LABELS[code].length).toBeGreaterThan(10);
    }
    expect(ReviewReasonCodeSchema.safeParse("ANYTHING_ELSE").success).toBe(false);
    expect(REVIEW_NOTE_MAX_LENGTH).toBe(500);
  });

  it("keeps the profile readable without the review fields, so a newer app works with an older API", () => {
    const base = {
      id: "u1",
      name: "Asha",
      email: "asha@example.com",
      role: "SERVICE_PROVIDER",
      phone: null,
      organizationId: "org1",
      organizationName: "Asha Clinic",
    };
    expect(ProfileDtoSchema.parse(base).organizationReviewStatus).toBeUndefined();
    expect(
      ProfileDtoSchema.parse({
        ...base,
        organizationReviewStatus: "REJECTED",
        reviewReasonCode: "INCOMPLETE_DETAILS",
        reviewNote: "Add the clinic's street address.",
      }),
    ).toMatchObject({ organizationReviewStatus: "REJECTED", reviewReasonCode: "INCOMPLETE_DETAILS" });
  });

  it("drops review fields sent in sign-up and location requests", () => {
    const review = { reviewStatus: "APPROVED", reviewedAt: "2026-12-11T00:00:00Z", reviewReasonCode: "OTHER", reviewNote: "x" };
    const signup = RegisterRequestSchema.parse({
      name: "Asha",
      email: "asha@example.com",
      password: "correct-horse-1",
      role: "SERVICE_PROVIDER",
      organizationName: "Asha Clinic",
      ...review,
    });
    const created = CreateLocationRequestSchema.parse({ name: "Main", ...review, organization: review });
    const updated = UpdateLocationRequestSchema.parse({ name: "Main", ...review, organization: review });
    for (const parsed of [signup, created, updated] as Array<Record<string, unknown>>) {
      for (const key of [...Object.keys(review), "organization"]) expect(parsed).not.toHaveProperty(key);
    }
  });

  it("tells a would-be owner that the clinic is reviewed before it is listed", () => {
    expect(CLINIC_REVIEW_NOTICE).toBe(
      "Clinic details and the owner's email are reviewed by Queue Manager before the clinic is listed.",
    );
  });
});
