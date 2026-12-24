import { CLINIC_REVIEW_NOTICE } from "@qm/shared";
import { describe, expect, it } from "vitest";
import { PRIVACY_CONTACT_EMAIL, PRIVACY_LEGAL_NAME, privacyPolicy } from "./privacyPolicy";

const allText = () =>
  privacyPolicy.sections.map((s) => [s.heading, ...s.paragraphs, ...(s.bullets ?? [])].join("\n")).join("\n");

// QM-46: the policy covers account data, queue data, SMS/WhatsApp alerts, retention,
// deletion requests and contact, and names the legal entity.
describe("privacyPolicy", () => {
  it("names the legal entity and the privacy contact", () => {
    expect(PRIVACY_LEGAL_NAME).toBe("Q Private Limited");
    expect(PRIVACY_CONTACT_EMAIL).toBe("qprivatelimitedcompany@gmail.com");
    expect(allText()).toContain(PRIVACY_LEGAL_NAME);
    expect(allText()).toContain(PRIVACY_CONTACT_EMAIL);
  });

  it("has a section for each topic Play and QM-46 require", () => {
    const headings = privacyPolicy.sections.map((s) => s.heading.toLowerCase());
    for (const topic of ["collect", "use", "sms", "share", "keep", "delet", "contact"]) {
      expect(headings.some((h) => h.includes(topic)), `no section about "${topic}"`).toBe(true);
    }
  });

  it("covers each data type declared in the Play data safety form", () => {
    const text = allText().toLowerCase();
    for (const item of ["name", "email", "phone", "age", "gender", "token", "password"]) {
      expect(text).toContain(item);
    }
  });

  // QM-81: owners are told their clinic and email are reviewed, and what happens to the note.
  it("says clinics are reviewed before they are listed, and that the reviewer's note is deleted with the owner", () => {
    expect(allText()).toContain(CLINIC_REVIEW_NOTICE);
    expect(allText()).toMatch(/owner's email address/);
    expect(allText()).toMatch(/also deletes any note our reviewer left/);
  });

  // QM-129: SMS and WhatsApp alerts carry the token and the count ahead, never a name.
  it("says alert messages carry no name", () => {
    expect(allText()).not.toMatch(/contains your name/);
    expect(allText()).toMatch(/never your name or the clinic's name/);
  });

  // QM-213: one SMS per alert, Indian mobiles only, and the 48-hour number hash.
  it("says how alerts are limited, and how long the coded phone number is kept", () => {
    expect(allText()).not.toMatch(/an SMS and a WhatsApp message/);
    expect(allText()).toMatch(/one SMS to your phone number, if it is an Indian mobile number/);
    expect(allText()).toMatch(/coded form of the number, which can only be matched to it with our secret key/);
    expect(allText()).toMatch(/about 48 hours after each message, also if you delete your account/);
    expect(allText()).toMatch(/backups keep copies for up to about 31 days/);
    // The hash is keyed, not irreversible: the notice must not claim otherwise (QM-213 review).
    expect(allText()).not.toMatch(/can't be turned back/);
  });

  // QM-215: a walk-in agrees at the desk and reads back a code; it counts for that visit only.
  it("says a walk-in is texted only after reading back a code at the desk, for that visit only", () => {
    expect(allText()).not.toMatch(/don't text visitors added at the desk/);
    expect(allText()).toMatch(/added at the desk as a walk-in, we text you only if you agree there and read back a one-time code/);
    expect(allText()).toMatch(/allows alerts for that visit only, and we keep it with the visit's record/);
  });

  // QM-227: a walk-in has no ticket on their phone, so the desk turns their alerts off.
  it("says how a walk-in stops alerts before the visit ends", () => {
    const sms = privacyPolicy.sections.find((s) => s.heading === "SMS alerts")?.paragraphs.join("\n") ?? "";
    expect(sms).toMatch(/to stop them sooner, ask the front desk to turn them off/);
  });

  // QM-75: withdrawing alert consent is as easy as giving it (DPDP): the ticket's own switch, not an email.
  it("says alerts for a visit in progress are turned off on the ticket, not by email", () => {
    const sms = privacyPolicy.sections.find((s) => s.heading.toLowerCase().includes("sms"));
    const text = sms?.paragraphs.join("\n") ?? "";
    expect(text).toMatch(/turn alerts off, or back on, for a visit already in progress with the same switch on your ticket/);
    expect(text).not.toMatch(/to stop alerts[^.]*email us/);
  });

  // QM-214, ADR-008 decision 7: the one-time code that confirms the phone before any text.
  it("says a one-time code confirms the phone, and that only the confirmation is kept", () => {
    expect(allText()).toMatch(
      /We send a one-time code by SMS through Twilio to confirm your phone before we text you; we keep only that you confirmed it and when\./,
    );
    expect(allText()).toMatch(/never used to sign you in/);
  });

  // QM-228, QM-233: walk-ins have no account to delete, so their details go by themselves.
  it("says when a walk-in's name, phone number, age, gender and notes are removed, what stays, and how long backups last", () => {
    const keep = privacyPolicy.sections.find((s) => s.heading === "How long we keep it")?.paragraphs.join("\n") ?? "";
    expect(keep).toMatch(/added at the desk as a walk-in, we remove your name, phone number, age, gender and any visit notes from the visit's record about 90 days after the visit/);
    expect(keep).toMatch(/next time a queue is used after that/);
    expect(keep).not.toMatch(/age and gender if you gave them/);
    expect(keep).toMatch(/The rest of the record stays.*: the token number, status and times, whether you agreed to alerts/);
    expect(keep).toMatch(/backups keep copies of removed details for up to about 31 days/);
    // Once the number is gone, a request that quotes it can't find the visit.
    expect(allText()).toMatch(/after about 90 days we can no longer find your visit by your name or number/);
  });

  it("has an effective date", () => {
    expect(privacyPolicy.effectiveDate).toMatch(/^\d{1,2} [A-Z][a-z]+ \d{4}$/);
  });
});
