import { describe, expect, it } from "vitest";
import { buildWalkInRequest, createWalkInKey, issuedElsewhereNote, walkInConfirmation, type WalkInForm } from "./walkIn";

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

// QM-156: a token issued after the operator switched location is confirmed on the new one, naming
// the location it was issued at, both on screen and to screen readers.
describe("issuedElsewhereNote", () => {
  const locations = [
    { id: "loc_1", name: "Front Desk" },
    { id: "loc_2", name: "Eye OPD" },
  ];

  it("names the token, the patient and the location it was issued at", () => {
    expect(issuedElsewhereNote({ tokenNumber: 12, patientName: "Meera" }, "loc_1", locations)).toBe(
      "Token 12 issued to Meera at Front Desk.",
    );
  });

  it("falls back to the previous location when that location is no longer listed", () => {
    expect(issuedElsewhereNote({ tokenNumber: 3, patientName: "Ravi" }, "loc_gone", locations)).toBe(
      "Token 3 issued to Ravi at the previous location.",
    );
  });
});

// QM-156: which confirmation an issued walk-in gets, depending on whether its location is still current.
describe("walkInConfirmation", () => {
  const locations = [
    { id: "loc_1", name: "Front Desk" },
    { id: "loc_2", name: "Eye OPD" },
  ];
  const issued = { tokenNumber: 7, patientName: "Asha" };

  it("shows no note at the location it was issued at: the card confirms it there", () => {
    expect(walkInConfirmation(issued, "loc_1", true, locations)).toEqual({
      announcement: "Token 7 issued to Asha.",
      note: null,
    });
  });

  it("after a switch, shows a note naming the issuing location and announces the same words", () => {
    expect(walkInConfirmation(issued, "loc_1", false, locations)).toEqual({
      announcement: "Token 7 issued to Asha at Front Desk.",
      note: "Token 7 issued to Asha at Front Desk.",
    });
  });
});
