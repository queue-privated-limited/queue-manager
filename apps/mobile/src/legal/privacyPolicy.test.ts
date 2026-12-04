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

  it("has an effective date", () => {
    expect(privacyPolicy.effectiveDate).toMatch(/^\d{1,2} [A-Z][a-z]+ \d{4}$/);
  });
});
