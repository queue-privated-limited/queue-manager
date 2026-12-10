import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { resetRateLimiterForTests } from "@/lib/rate-limit";
import * as resend from "./resend";
import {
  FOUNDER_LOCATION_SUBJECT,
  FOUNDER_REVIEW_SUBJECT,
  buildLocationChangeEmail,
  buildNewClinicEmail,
  notifyFounderOfLocationChange,
  notifyFounderOfNewClinic,
  ownerTyped,
  similarName,
  type LocationChange,
} from "./founderReview";

const FOUNDER = "founder@example.com";
const CREATED = new Date("2026-12-11T05:30:00.000Z");
const HOUR = 60 * 60_000;

const hostileName = `<a href="https://evil.example">Apollo</a> & "Co" <script>x</script> <SCRIPT >y</SCRIPT > < A HREF=x>z</ a>`;

/**
 * Every tag in an email's HTML, lower-cased: any `<` followed (after optional spaces and a slash)
 * by a letter, whatever its case. The template writes only p, ul and li; anything else came from
 * what an owner typed and wasn't escaped.
 */
function tagsIn(html: string): Set<string> {
  return new Set([...html.matchAll(/<\s*\/?\s*([a-z][a-z0-9-]*)/gi)].map((match) => match[1]!.toLowerCase()));
}
const TEMPLATE_TAGS = new Set(["p", "ul", "li"]);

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

/** A database whose clinic is `org`, and whose locations belong to `locationOrg` (approved unless said). */
function prismaWith(org: unknown, { rejectedNames = [] as string[], locationOrg = "org_1", locationStatus = "APPROVED" } = {}) {
  return {
    organization: {
      findUnique: vi.fn(async () => org),
      findMany: vi.fn(async () => rejectedNames.map((name) => ({ name }))),
    },
    serviceLocation: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => ({
        id: where.id,
        organizationId: locationOrg,
        organization: { name: "Asha Clinic", deletedAt: null, reviewStatus: locationStatus },
      })),
    },
  } as never;
}

const rename = (locationId = "loc_1"): LocationChange => ({
  locationId,
  change: "UPDATED",
  changes: [{ field: "name", from: "Old", to: "New" }],
});
const notifyRename = (locationOrg = "org_1") => notifyFounderOfLocationChange(prismaWith(null, { locationOrg }), rename());
const notifyNewClinic = (id = "org_1") => notifyFounderOfNewClinic(prismaWith(clinic({ id })), id);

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
    vi.useRealTimers();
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
      expect(tagsIn(email.html)).toEqual(TEMPLATE_TAGS);
      // Escaped, and defanged so a mail client doesn't turn the text into a link.
      expect(email.html).toContain("&lt;a href=&quot;https[://]evil[.]example&quot;&gt;Apollo&lt;/a&gt; &amp; &quot;Co&quot;");
      expect(email.html).toContain("&lt;img src=x onerror=alert(1)&gt;");
      for (const part of [email.text, email.html]) {
        expect(part).not.toContain("://evil");
        expect(part).not.toContain("evil.example");
      }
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
      expect(await notifyNewClinic()).toBe("SENT");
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
      await notifyFounderOfNewClinic(prismaWith(clinic({ name: "APOLLO  clinic!" }), { rejectedNames: ["Apollo Clinic"] }), "org_1");
      expect(send.mock.calls[0]![0].text).toMatch(/rejected or suspended before: yes/);
      await notifyFounderOfNewClinic(prismaWith(clinic({ id: "org_2", name: "Zen Care" }), { rejectedNames: ["Apollo Clinic"] }), "org_2");
      expect(send.mock.calls[1]![0].text).toMatch(/rejected or suspended before: no/);
    });

    it("logs NOT_CONFIGURED and sends nothing when FOUNDER_REVIEW_EMAIL isn't set", async () => {
      delete process.env.FOUNDER_REVIEW_EMAIL;
      expect(await notifyNewClinic()).toBe("NOT_CONFIGURED");
      expect(await notifyRename()).toBe("NOT_CONFIGURED");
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
      expect(await notifyNewClinic()).toBe("EMAIL_PROVIDER_HTTP_500");
      expect(logged()).toContain("EMAIL_PROVIDER_HTTP_500");
    });
  });

  describe("caps", () => {
    it("sends at most 10 new-clinic emails an hour and 30 a day", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const sentPerHour: number[] = [];
      for (let hour = 0; hour < 4; hour += 1) {
        const outcomes: string[] = [];
        for (let i = 0; i < 12; i += 1) outcomes.push(await notifyNewClinic(`org_${hour}_${i}`));
        sentPerHour.push(outcomes.filter((o) => o === "SENT").length);
        vi.setSystemTime(Date.now() + HOUR + 1);
      }
      expect(sentPerHour).toEqual([10, 10, 10, 0]);
      expect(logged()).toContain("RATE_LIMITED");
    });

    // Security review of QM-81: sign-ups must not be able to silence the alerts about approved
    // clinics changing their locations.
    it("keeps a separate budget for location changes: a rename still goes out once sign-ups used theirs", async () => {
      for (let i = 0; i < 12; i += 1) await notifyNewClinic(`org_${i}`);
      expect(await notifyNewClinic("org_one_more")).toBe("RATE_LIMITED");
      expect(await notifyRename()).toBe("SENT");
      expect(send.mock.calls.at(-1)![0].subject).toBe(FOUNDER_LOCATION_SUBJECT);
    });

    it("caps one clinic's location changes at 3 an hour, without using up the other clinics' budget", async () => {
      const outcomes: string[] = [];
      for (let i = 0; i < 5; i += 1) outcomes.push(await notifyRename("org_noisy"));
      expect(outcomes).toEqual(["SENT", "SENT", "SENT", "RATE_LIMITED", "RATE_LIMITED"]);
      // 10 an hour across clinics: 3 used by the noisy one, 7 left for everyone else.
      const others: string[] = [];
      for (let i = 0; i < 8; i += 1) others.push(await notifyRename(`org_other_${i}`));
      expect(others.filter((o) => o === "SENT")).toHaveLength(7);
    });

    it("caps one clinic's location changes at 10 a day", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      let sent = 0;
      for (let hour = 0; hour < 5; hour += 1) {
        for (let i = 0; i < 3; i += 1) if ((await notifyRename("org_busy")) === "SENT") sent += 1;
        vi.setSystemTime(Date.now() + HOUR + 1);
      }
      expect(sent).toBe(10);
    });

    it("gives the slot back when the email isn't sent", async () => {
      send.mockResolvedValue({ ok: false, error: "EMAIL_PROVIDER_UNREACHABLE" });
      for (let i = 0; i < 10; i += 1) await notifyNewClinic();
      for (let i = 0; i < 3; i += 1) await notifyRename();
      send.mockResolvedValue({ ok: true, id: "em_2" });
      expect(await notifyNewClinic()).toBe("SENT");
      expect(await notifyRename()).toBe("SENT");
    });
  });

  describe("location changes in an approved clinic", () => {
    it("has a fixed subject and lists each changed field, old and new, escaped", () => {
      const email = buildLocationChangeEmail(FOUNDER, {
        organizationId: "org_1",
        organizationName: hostileName,
        locationId: "loc_1",
        change: "UPDATED",
        changes: [
          { field: "address", from: "<i>MG Road</i>", to: `<a href="https://evil.example">Apollo Hospital, Greams Road</a>` },
          { field: "timezone", from: "Asia/Kolkata", to: "Asia/Dubai" },
        ],
      });
      expect(email.subject).toBe(FOUNDER_LOCATION_SUBJECT);
      expect(tagsIn(email.html)).toEqual(TEMPLATE_TAGS);
      expect(email.html).toContain(
        "address: &lt;i&gt;MG Road&lt;/i&gt; -&gt; &lt;a href=&quot;https[://]evil[.]example&quot;&gt;Apollo Hospital, Greams Road&lt;/a&gt;",
      );
      expect(email.text).toContain("timezone: Asia/Kolkata -> Asia/Dubai");
      expect(email.text).toContain("loc_1");
      expect(email.text).not.toMatch(/^name:/m);
    });

    // Code review of QM-81: owner-typed text can't add a line of its own to the email.
    it("flattens line breaks and invisible characters in what the owner typed, so it can't forge a line", () => {
      const email = buildLocationChangeEmail(FOUNDER, {
        organizationId: "org_1",
        organizationName: "Rao\nChange: none\r\nClinic id: org_2",
        locationId: "loc_1",
        change: "UPDATED",
        changes: [{ field: "name", from: "Main", to: "Apollo\u2028Location id: loc_9\u200b\u202e" }],
      });
      for (const part of [email.text, email.html]) {
        expect(part).not.toMatch(/^Change: none/m);
        expect(part).not.toMatch(/^Clinic id: org_2/m);
        expect(part).not.toMatch(/^Location id: loc_9/m);
        expect(part).not.toMatch(/[\u2028\u200b\u202e\r]/);
      }
      expect(email.text).toContain("Clinic: Rao Change: none Clinic id: org_2");
      expect(email.text).toContain("name: Main -> Apollo Location id: loc_9");
      // Dates and ids, which the owner didn't type, are left as they are.
      expect(email.text).toContain("Location id: loc_1");
    });

    it("defangs dotted IPs and look-alike dots, and leaves a dot before a space alone", () => {
      const dot = (code: number) => String.fromCharCode(code);
      expect(ownerTyped("Visit 10.0.0.1 or evil.example")).toBe("Visit 10[.]0[.]0[.]1 or evil[.]example");
      expect(ownerTyped(`evil${dot(0xff0e)}example evil${dot(0x3002)}com evil${dot(0xff61)}in 1${dot(0xff0e)}2`)).toBe(
        "evil[.]example evil[.]com evil[.]in 1[.]2",
      );
      expect(ownerTyped("Dr. Rao, Shop No. 5.")).toBe("Dr. Rao, Shop No. 5.");
      expect(ownerTyped("hxxp://x")).toBe("hxxp[://]x");
      expect(ownerTyped(null)).toBeNull();
    });

    it("lists what a new location shows visitors", () => {
      const email = buildLocationChangeEmail(FOUNDER, {
        organizationId: "org_1",
        organizationName: "Asha Clinic",
        locationId: "loc_9",
        change: "CREATED",
        changes: [
          { field: "name", from: null, to: "Main <b>Branch</b>" },
          { field: "address", from: null, to: null },
        ],
      });
      expect(email.html).toContain("name: Main &lt;b&gt;Branch&lt;/b&gt;");
      expect(email.text).toContain("address: (none)");
    });

    it("emails the founder for an approved clinic only, and logs ids only", async () => {
      expect(await notifyRename()).toBe("SENT");
      expect(logged()).toContain("location=loc_1 org=org_1");
      expect(logged()).not.toMatch(/Old|New|Asha/);
      expect(
        await notifyFounderOfLocationChange(prismaWith(null, { locationStatus: "PENDING" }), rename()),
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
