import { describe, expect, it } from "vitest";
import {
  AlertsAvailabilitySchema,
  ApiErrorSchema,
  IndianMobileSchema,
  JoinQueueErrorCodeSchema,
  JoinQueueRequestSchema,
  PHONE_CODE_LENGTH,
  PHONE_CODE_TTL_SECONDS,
  PHONE_RESEND_COOLDOWN_SECONDS,
  PhoneVerifyCheckRequestSchema,
  PhoneVerifyErrorCodeSchema,
  PhoneVerifyStartRequestSchema,
  PhoneVerifyStartResponseSchema,
  ProfileDtoSchema,
  ProfileResponseSchema,
} from "./index";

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

// QM-214, ADR-008 decision 3: verify the account phone with a one-time code.
describe("phone verification contract (QM-214)", () => {
  it("accepts only Indian mobiles, normalized to E.164", () => {
    expect(IndianMobileSchema.parse("98765 43210")).toBe("+919876543210");
    expect(IndianMobileSchema.parse("+91 6000000001")).toBe("+916000000001");
    for (const phone of ["+14155551234", "+915123456789", "12345", "", "+9198765432100"]) {
      const parsed = IndianMobileSchema.safeParse(phone);
      expect(parsed.success, phone).toBe(false);
      expect(parsed.error?.issues[0]?.message).toBe("Enter an Indian mobile number");
    }
  });

  it("starts with the phone only, and answers the same status whatever happened", () => {
    expect(PhoneVerifyStartRequestSchema.parse({ phone: "9876543210" })).toEqual({ phone: "+919876543210" });
    expect(PhoneVerifyStartRequestSchema.safeParse({}).success).toBe(false);
    expect(PhoneVerifyStartResponseSchema.parse({ status: "CODE_SENT_IF_ALLOWED" })).toEqual({ status: "CODE_SENT_IF_ALLOWED" });
    expect(PhoneVerifyStartResponseSchema.safeParse({ status: "SENT" }).success).toBe(false);
  });

  it("checks the code only: six digits, never a phone", () => {
    expect(PhoneVerifyCheckRequestSchema.parse({ code: "123456" })).toEqual({ code: "123456" });
    // A phone in the body is dropped: the phone comes from the server's pending row.
    expect(PhoneVerifyCheckRequestSchema.parse({ code: "123456", phone: "+919876543210" })).toEqual({ code: "123456" });
    for (const code of ["12345", "1234567", "12a456", " 123456", 123456]) {
      expect(PhoneVerifyCheckRequestSchema.safeParse({ code }).success, String(code)).toBe(false);
    }
  });

  it("has the Verify service's settings as constants", () => {
    expect(PHONE_CODE_LENGTH).toBe(6);
    expect(PHONE_CODE_TTL_SECONDS).toBe(600);
    expect(PHONE_RESEND_COOLDOWN_SECONDS).toBe(60);
  });

  it("lists its refusal codes, which travel in the error envelope as plain strings", () => {
    expect(PhoneVerifyErrorCodeSchema.options).toEqual([
      "PHONE_CODE_INCORRECT",
      "PHONE_CODE_EXPIRED",
      "PHONE_VERIFICATION_UNAVAILABLE",
    ]);
    expect(JoinQueueErrorCodeSchema.options).toContain("PHONE_NOT_VERIFIED");
    for (const code of [...PhoneVerifyErrorCodeSchema.options, "PHONE_NOT_VERIFIED"]) {
      expect(ApiErrorSchema.safeParse({ error: { code, message: "No." } }).success).toBe(true);
    }
  });

  it("adds phoneVerified to the profile and phoneVerification to alerts, both optional", () => {
    expect(ProfileDtoSchema.parse({ ...user, phoneVerified: true }).phoneVerified).toBe(true);
    expect(ProfileDtoSchema.parse(user).phoneVerified).toBeUndefined();
    expect(AlertsAvailabilitySchema.parse({ sms: false, phoneVerification: true })).toEqual({ sms: false, phoneVerification: true });
    expect(AlertsAvailabilitySchema.parse({ sms: false })).toEqual({ sms: false });
    // An installed app's profile schema has neither field, and still reads the new answer.
    const installed = ProfileResponseSchema.extend({
      user: ProfileDtoSchema.omit({ phoneVerified: true }),
      alerts: AlertsAvailabilitySchema.omit({ phoneVerification: true }).optional(),
    });
    expect(installed.safeParse({ user: { ...user, phoneVerified: true }, alerts: { sms: true, phoneVerification: true } }).success).toBe(true);
  });

  it("still accepts phoneNumber on join, so older apps parse, though the API ignores it", () => {
    const parsed = JoinQueueRequestSchema.parse({ locationId: "loc_1", phoneNumber: "9876543210", idempotencyKey: "idem-12345678" });
    expect(parsed.phoneNumber).toBe("+919876543210");
  });
});
