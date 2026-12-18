import { describe, expect, it } from "vitest";
import { ProfileResponseSchema, QueueEntryResponseSchema } from "./index";

const user = {
  id: "u_1",
  name: "Rohit",
  email: "rohit@example.com",
  role: "USER",
  phone: "+919876543210",
  organizationId: null,
  organizationName: null,
  organizationReviewStatus: null,
};

// QM-212: `GET /auth/me` says whether SMS alerts can be turned on; the field is additive.
describe("alerts on GET /auth/me (QM-212)", () => {
  it("reads alerts.sms", () => {
    expect(ProfileResponseSchema.parse({ user, alerts: { sms: false } }).alerts).toEqual({ sms: false });
    expect(ProfileResponseSchema.parse({ user, alerts: { sms: true } }).alerts).toEqual({ sms: true });
  });

  it("is ignored by an installed app, whose profile schema has no alerts", () => {
    // The response schema as v0.12.0 and earlier ship it.
    const installed = ProfileResponseSchema.omit({ alerts: true });
    const parsed = installed.safeParse({ user, alerts: { sms: false } });
    expect(parsed.success).toBe(true);
    expect(parsed.data).toEqual({ user });
  });

  it("reads an older API's profile, which has no alerts", () => {
    expect(ProfileResponseSchema.parse({ user }).alerts).toBeUndefined();
  });

  it("refuses an alerts value that isn't a boolean", () => {
    expect(ProfileResponseSchema.safeParse({ user, alerts: { sms: "no" } }).success).toBe(false);
  });

  it("lets join and walk-in answer the stored consent in the ticket, a field installed apps already read", () => {
    const entry = {
      id: "qe_1",
      locationId: "loc_1",
      locationName: "Andheri West OPD",
      patientName: "Rohit",
      tokenNumber: 4,
      queueDate: "2026-12-04",
      entryType: "ONLINE",
      status: "WAITING",
      positionAhead: 3,
      smsConsent: false,
      notifiedAt: null,
      createdAt: "2026-12-04T12:00:00.000Z",
    };
    expect(QueueEntryResponseSchema.parse({ entry }).entry.smsConsent).toBe(false);
  });
});
