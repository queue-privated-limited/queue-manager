import { describe, expect, it } from "vitest";
import {
  ApiErrorSchema,
  MyQueueResponseSchema,
  TicketAlertsErrorCodeSchema,
  TicketAlertsResponseSchema,
  UpdateTicketAlertsRequestSchema,
} from "./index";

// QM-75: a visitor turns SMS alerts on or off for one of their own tickets.
describe("PATCH /queue/{id}/alerts contract (QM-75)", () => {
  it("takes the consent as a boolean, and nothing else in its place", () => {
    expect(UpdateTicketAlertsRequestSchema.parse({ smsConsent: false })).toEqual({ smsConsent: false });
    expect(UpdateTicketAlertsRequestSchema.parse({ smsConsent: true })).toEqual({ smsConsent: true });
    for (const body of [{}, { smsConsent: "false" }, { smsConsent: 0 }, { smsConsent: null }]) {
      expect(UpdateTicketAlertsRequestSchema.safeParse(body).success).toBe(false);
    }
  });

  it("answers the ticket's id and the consent stored", () => {
    const parsed = TicketAlertsResponseSchema.parse({ entry: { id: "qe_1", smsConsent: false } });
    expect(parsed.entry).toEqual({ id: "qe_1", smsConsent: false });
    expect(TicketAlertsResponseSchema.safeParse({ entry: { id: "qe_1" } }).success).toBe(false);
  });

  it("lists its refusal codes, which travel in the error envelope as plain strings", () => {
    expect(TicketAlertsErrorCodeSchema.options).toEqual([
      "ENTRY_NOT_FOUND",
      "ENTRY_NOT_ACTIVE",
      "SMS_NOT_CONFIGURED",
      "PHONE_INVALID",
      // QM-223: turning alerts on needs a verified phone (ADR-008 decision 4).
      "PHONE_NOT_VERIFIED",
    ]);
    // An installed app reads any refusal through the envelope, whose code is a string, so a code it
    // doesn't know is still a refusal it can show (System-Architecture.md, "Changing a response").
    for (const code of TicketAlertsErrorCodeSchema.options) {
      expect(ApiErrorSchema.safeParse({ error: { code, message: "No." } }).success).toBe(true);
    }
  });

  it("leaves the tickets installed apps read unchanged: smsConsent is already an optional field there", () => {
    const entry = {
      id: "qe_1",
      locationId: "loc_1",
      locationName: "Andheri West OPD",
      patientName: "Rohit",
      tokenNumber: 4,
      queueDate: "2026-12-18",
      entryType: "ONLINE",
      status: "WAITING",
      positionAhead: 3,
      smsConsent: false,
      createdAt: "2026-12-18T04:00:00.000Z",
    };
    expect(MyQueueResponseSchema.parse({ entries: [entry] }).entries[0]?.smsConsent).toBe(false);
  });
});
