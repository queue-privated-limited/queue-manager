import { normalizePhone } from "@qm/shared";
import { describe, expect, it } from "vitest";
import {
  DEV_CLINICS,
  DEV_VISITORS,
  DEV_WALK_INS,
  devDeskEmail,
  devListingAddress,
  devLocationId,
  devOwnerEmail,
} from "./devClinics";

describe("dev clinics (QM-85)", () => {
  it("has unique slugs that are safe in ids and email domains", () => {
    const slugs = DEV_CLINICS.map((c) => c.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    for (const slug of slugs) expect(slug).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
  });

  it("only lists clinics in Goregaon East, with a name and a full address", () => {
    expect(DEV_CLINICS.length).toBeGreaterThanOrEqual(5);
    for (const clinic of DEV_CLINICS) {
      expect(clinic.name.trim()).not.toBe("");
      expect(clinic.address).toContain("Goregaon East, Mumbai");
    }
  });

  it("gives every clinic its own location id and demo accounts on a reserved domain", () => {
    const ids = new Set<string>();
    for (const clinic of DEV_CLINICS) {
      for (const value of [devLocationId(clinic), devOwnerEmail(clinic), devDeskEmail(clinic)]) {
        expect(ids.has(value)).toBe(false);
        ids.add(value);
      }
      // .example can never be a real mailbox (RFC 2606), so no real clinic gets mail.
      expect(devOwnerEmail(clinic)).toMatch(/\.example$/);
      expect(devDeskEmail(clinic)).toMatch(/\.example$/);
    }
  });

  it("marks every listing as a test listing, because the clinics are real", () => {
    for (const clinic of DEV_CLINICS) {
      expect(devListingAddress(clinic)).toContain(clinic.address);
      expect(devListingAddress(clinic)).toContain("test listing");
    }
  });

  it("uses distinct demo walk-in phone numbers", () => {
    expect(new Set(DEV_WALK_INS.map((w) => w.phoneNumber)).size).toBe(DEV_WALK_INS.length);
  });

  it("seeds the e2e suite a visitor of its own, apart from the testers' demo visitor (QM-200)", () => {
    const emails = DEV_VISITORS.map((visitor) => visitor.email);
    expect(emails).toEqual(["visitor@queue-manager-dev.example", "e2e-visitor@queue-manager-dev.example"]);
    for (const email of emails) expect(email).toMatch(/\.example$/);
  });

  // QM-205: joining a queue needs a phone on the account (POST /queue/join answers 400
  // PHONE_REQUIRED without one, and PHONE_INVALID for one normalizePhone refuses). The e2e visitor
  // was seeded without one, so every join by the suite was refused.
  it("gives every seeded visitor a valid phone number of its own, so each can join a queue (QM-205)", () => {
    for (const visitor of DEV_VISITORS) {
      expect(visitor.phone, visitor.email).toBeTruthy();
      expect(normalizePhone(visitor.phone ?? ""), visitor.email).toBe(visitor.phone);
    }
    const phones = [...DEV_VISITORS.map((visitor) => visitor.phone), ...DEV_WALK_INS.map((w) => w.phoneNumber)];
    expect(new Set(phones).size).toBe(phones.length);
  });
});
