import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { resetRateLimiterForTests } from "@/lib/rate-limit";
import * as resend from "./resend";
import {
  FOUNDER_EMAILS_PER_DAY,
  FOUNDER_EMAILS_PER_HOUR,
  FOUNDER_LOCATION_SUBJECT,
  FOUNDER_REVIEW_SUBJECT,
  buildLocationChangeEmail,
  buildNewClinicEmail,
  notifyFounderOfLocationChange,
  notifyFounderOfNewClinic,
  similarName,
} from "./founderReview";

const FOUNDER = "founder@example.com";
const CREATED = new Date("2026-12-11T05:30:00.000Z");

const hostileName = `<a href="https://evil.example">Apollo</a> & "Co" <script>x</script>`;

/** A clinic as the founder email reads it. */
function clinic(overrides: Record<string, unknown> = {}) {
  return {
    id: "org_1",
    name: "Asha Clinic",
    createdAt: CREATED,
    reviewStatus: "PENDING",
    deletedAt: null,
    _count: { locations: 2 },
    members: [{ category: "Dental", user: { email: "owner@example.com", phone: "+919811111111" } }],
    ...overrides,
  };
}

function prismaWith(org: unknown, rejectedNames: string[] = []) {
  return {
    organization: {
      findUnique: vi.fn(async () => org),
      findMany: vi.fn(async () => rejectedNames.map((name) => ({ name }))),
    },
    serviceLocation: {
      findUnique: vi.fn(async () => ({
        id: "loc_1",
        name: "Main <b>Branch</b>",
        organizationId: "org_1",
        organization: { name: "Asha Clinic", deletedAt: null, reviewStatus: "APPROVED" },
      })),
    },
  } as never;
}

describe("founder review emails (QM-81)", () => {
  let send: MockInstance<typeof resend.sendEmail>;
  let warn: MockInstance<typeof console.warn>;
  let info: MockInstance<typeof console.info>;

  beforeEach(() => {
    resetRateLimiterForTests();
    process.env.FOUNDER_REVIEW_EMAIL = FOUNDER;
    send = vi.spyOn(resend, "sendEmail").mockResolvedValue({ ok: true, id: "em_1" });
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    info = vi.spyOn(console, "info").mockImplementation(() => {});
  });
  afterEach(() => {
    delete process.env.FOUNDER_REVIEW_EMAIL;
    vi.restoreAllMocks();
  });

  /** Everything logged, as one string. */
  const logged = () => [...warn.mock.calls, ...info.mock.calls].flat().join("\n");

  describe("the new-clinic email", () => {
    const facts = {
      organizationId: "org_1",
      name: hostileName,
      category: `<img src=x onerror=alert(1)>`,
      locationCount: 2,
      createdAt: CREATED,
      ownerEmail: "owner@example.com",
      similarNameRejected: true,
    };

    it("has a fixed subject, escapes what the owner typed, and holds no links", () => {
      const email = buildNewClinicEmail(FOUNDER, facts);
      expect(email.to).toBe(FOUNDER);
      expect(email.subject).toBe(FOUNDER_REVIEW_SUBJECT);
      expect(email.html).not.toContain("<a ");
      expect(email.html).not.toContain("<script>");
      expect(email.html).not.toContain("<img");
      expect(email.html).toContain("&lt;a href=&quot;https://evil.example&quot;&gt;Apollo&lt;/a&gt; &amp; &quot;Co&quot;");
      expect(email.html).toContain("&lt;img src=x onerror=alert(1)&gt;");
      for (const part of [email.text, email.html]) {
        expect(part).toContain("org_1");
        expect(part).toContain("owner@example.com");
        expect(part).toContain("2026-12-11T05:30:00.000Z");
        expect(part).toMatch(/Locations: 2/);
        expect(part).toMatch(/similar name was rejected or suspended before: yes/i);
        expect(part).toContain("review-clinics");
      }
    });
  });

  describe("notifyFounderOfNewClinic", () => {
    it("emails the founder about a pending clinic, without the owner's phone, and logs ids and codes only", async () => {
      expect(await notifyFounderOfNewClinic(prismaWith(clinic()), "org_1")).toBe("SENT");
      expect(send).toHaveBeenCalledTimes(1);
      const email = send.mock.calls[0]![0];
      expect(email.to).toBe(FOUNDER);
      expect(email.subject).toBe(FOUNDER_REVIEW_SUBJECT);
      expect(`${email.text}${email.html}`).not.toContain("+919811111111");
      expect(`${email.text}${email.html}`).toContain("Dental");
      expect(logged()).toContain("org_1");
      expect(logged()).toContain("SENT");
      expect(logged()).not.toContain("Asha");
      expect(logged()).not.toContain("owner@example.com");
      expect(logged()).not.toContain(FOUNDER);
    });

    it("flags a name like one rejected or suspended before", async () => {
      await notifyFounderOfNewClinic(prismaWith(clinic({ name: "APOLLO  clinic!" }), ["Apollo Clinic"]), "org_1");
      expect(send.mock.calls[0]![0].text).toMatch(/rejected or suspended before: yes/);
      await notifyFounderOfNewClinic(prismaWith(clinic({ id: "org_2", name: "Zen Care" }), ["Apollo Clinic"]), "org_2");
      expect(send.mock.calls[1]![0].text).toMatch(/rejected or suspended before: no/);
    });

    it("logs NOT_CONFIGURED and sends nothing when FOUNDER_REVIEW_EMAIL isn't set", async () => {
      delete process.env.FOUNDER_REVIEW_EMAIL;
      expect(await notifyFounderOfNewClinic(prismaWith(clinic()), "org_1")).toBe("NOT_CONFIGURED");
      expect(send).not.toHaveBeenCalled();
      expect(logged()).toContain("NOT_CONFIGURED");
    });

    it("sends nothing for a clinic that is no longer pending or doesn't exist", async () => {
      expect(await notifyFounderOfNewClinic(prismaWith(clinic({ reviewStatus: "APPROVED" })), "org_1")).toBe("SKIPPED");
      expect(await notifyFounderOfNewClinic(prismaWith(null), "org_1")).toBe("SKIPPED");
      expect(send).not.toHaveBeenCalled();
    });

    it("logs the provider's error code, not the message", async () => {
      send.mockResolvedValueOnce({ ok: false, error: "EMAIL_PROVIDER_HTTP_500" });
      expect(await notifyFounderOfNewClinic(prismaWith(clinic()), "org_1")).toBe("EMAIL_PROVIDER_HTTP_500");
      expect(logged()).toContain("EMAIL_PROVIDER_HTTP_500");
    });
  });

  describe("the global cap", () => {
    it(`sends at most ${FOUNDER_EMAILS_PER_HOUR} an hour and ${FOUNDER_EMAILS_PER_DAY} a day, across both kinds`, async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        const outcomes: string[] = [];
        for (let hour = 0; hour < 4; hour += 1) {
          for (let i = 0; i < 12; i += 1) {
            const notify =
              i % 2 === 0
                ? notifyFounderOfNewClinic(prismaWith(clinic({ id: `org_${hour}_${i}` })), `org_${hour}_${i}`)
                : notifyFounderOfLocationChange(prismaWith(clinic()), { locationId: "loc_1", change: "RENAMED", previousName: "Old" });
            outcomes.push(await notify);
          }
          vi.setSystemTime(Date.now() + 60 * 60_000 + 1);
        }
        const sentPerHour = [0, 1, 2, 3].map((h) => outcomes.slice(h * 12, h * 12 + 12).filter((o) => o === "SENT").length);
        expect(sentPerHour).toEqual([10, 10, 10, 0]);
        expect(outcomes.filter((o) => o === "RATE_LIMITED")).toHaveLength(48 - 30);
        expect(send).toHaveBeenCalledTimes(30);
        expect(logged()).toContain("RATE_LIMITED");
      } finally {
        vi.useRealTimers();
      }
    });

    it("gives the slot back when the email isn't sent", async () => {
      send.mockResolvedValue({ ok: false, error: "EMAIL_PROVIDER_UNREACHABLE" });
      for (let i = 0; i < FOUNDER_EMAILS_PER_HOUR; i += 1) await notifyFounderOfNewClinic(prismaWith(clinic()), "org_1");
      send.mockResolvedValue({ ok: true, id: "em_2" });
      expect(await notifyFounderOfNewClinic(prismaWith(clinic()), "org_1")).toBe("SENT");
    });
  });

  describe("location changes in an approved clinic", () => {
    it("has a fixed subject and escapes the names", () => {
      const email = buildLocationChangeEmail(FOUNDER, {
        organizationId: "org_1",
        organizationName: hostileName,
        locationId: "loc_1",
        change: "RENAMED",
        name: "<b>New</b>",
        previousName: "<i>Old</i>",
      });
      expect(email.subject).toBe(FOUNDER_LOCATION_SUBJECT);
      expect(email.html).not.toMatch(/<(a|b|i|script)[ >]/);
      expect(email.html).toContain("&lt;b&gt;New&lt;/b&gt;");
      expect(email.html).toContain("&lt;i&gt;Old&lt;/i&gt;");
      expect(email.text).toContain("loc_1");
    });

    it("emails the founder for an approved clinic only", async () => {
      expect(
        await notifyFounderOfLocationChange(prismaWith(clinic()), { locationId: "loc_1", change: "CREATED", previousName: null }),
      ).toBe("SENT");
      expect(send.mock.calls[0]![0].html).toContain("Main &lt;b&gt;Branch&lt;/b&gt;");

      const pending = prismaWith(clinic()) as unknown as { serviceLocation: { findUnique: ReturnType<typeof vi.fn> } };
      pending.serviceLocation.findUnique.mockResolvedValueOnce({
        id: "loc_1",
        name: "Main",
        organizationId: "org_1",
        organization: { name: "Asha Clinic", deletedAt: null, reviewStatus: "PENDING" },
      });
      expect(
        await notifyFounderOfLocationChange(pending as never, { locationId: "loc_1", change: "CREATED", previousName: null }),
      ).toBe("SKIPPED");
      expect(send).toHaveBeenCalledTimes(1);
    });
  });

  it("compares names ignoring case, spacing, punctuation and accents", () => {
    expect(similarName("Apollo Clinic", "apollo-CLINIC!")).toBe(true);
    expect(similarName("Élan Dental", "elan dental")).toBe(true);
    expect(similarName("Apollo Clinic", "Apollo Dental")).toBe(false);
    expect(similarName("!!!", "???")).toBe(false);
  });
});
