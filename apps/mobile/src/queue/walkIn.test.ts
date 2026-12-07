import { describe, expect, it } from "vitest";
import { buildWalkInRequest, createWalkInKey, type WalkInForm } from "./walkIn";

const form = (over: Partial<WalkInForm> = {}): WalkInForm => ({
  patientName: " Meera ",
  phoneNumber: "",
  ageText: "",
  gender: null,
  smsConsent: false,
  ...over,
});

// QM-65: safe-to-retry walk-in intake, with the phone optional unless alerts are on.
describe("buildWalkInRequest", () => {
  it("accepts a walk-in with no phone when alerts are off", () => {
    expect(buildWalkInRequest("loc_1", form(), "key-12345678")).toEqual({
      ok: true,
      body: { locationId: "loc_1", patientName: "Meera", smsConsent: false, idempotencyKey: "key-12345678" },
    });
  });

  it("asks for a phone when alerts are on", () => {
    expect(buildWalkInRequest("loc_1", form({ smsConsent: true }), "key-12345678")).toMatchObject({ ok: false });
  });

  it("normalizes the phone and keeps consent, age and gender", () => {
    const res = buildWalkInRequest("loc_1", form({ phoneNumber: "98765 43210", smsConsent: true, ageText: "72", gender: "FEMALE" }), "key-12345678");
    expect(res).toMatchObject({
      ok: true,
      body: { phoneNumber: "+919876543210", smsConsent: true, age: 72, gender: "FEMALE" },
    });
  });

  it("rejects a bad phone, a bad age, or a missing name", () => {
    expect(buildWalkInRequest("loc_1", form({ phoneNumber: "123" }), "key-12345678")).toMatchObject({ ok: false });
    expect(buildWalkInRequest("loc_1", form({ ageText: "7.5" }), "key-12345678")).toMatchObject({ ok: false });
    expect(buildWalkInRequest("loc_1", form({ ageText: "131" }), "key-12345678")).toMatchObject({ ok: false });
    expect(buildWalkInRequest("loc_1", form({ patientName: "  " }), "key-12345678")).toMatchObject({ ok: false });
  });

  it("sends the override only when the desk confirms a shared phone", () => {
    const res = buildWalkInRequest("loc_1", form({ phoneNumber: "9876543210" }), "key-12345678", true);
    expect(res).toMatchObject({ ok: true, body: { allowDuplicatePhone: true } });
  });

  it("makes keys the API accepts, different each time", () => {
    const a = createWalkInKey();
    expect(a.length).toBeGreaterThanOrEqual(8);
    expect(a.length).toBeLessThanOrEqual(128);
    expect(createWalkInKey()).not.toBe(a);
  });
});
