import { describe, expect, it } from "vitest";
import {
  CreateLocationRequestSchema,
  HealthResponseSchema,
  InviteOperatorRequestSchema,
  JoinQueueRequestSchema,
  LOCATION_SEARCH_MAX_LENGTH,
  LOCATION_SEARCH_MAX_WORDS,
  LocationListQuerySchema,
  NewPasswordSchema,
  PASSWORD_TOO_COMMON_MESSAGE,
  PASSWORD_TOO_SHORT_MESSAGE,
  ResetPasswordRequestSchema,
  isTooCommonPassword,
  PhoneSchema,
  ProfileDtoSchema,
  RegisterRequestSchema,
  SelfRegisterRoleSchema,
  UpdateLocationRequestSchema,
  UpdateProfileRequestSchema,
  WalkInRequestSchema,
} from "./index";

describe("@qm/shared schemas", () => {
  it("prevents OPERATOR self-registration", () => {
    const res = SelfRegisterRoleSchema.safeParse("OPERATOR");
    expect(res.success).toBe(false);
  });

  it("validates a USER registration payload and normalizes email", () => {
    const parsed = RegisterRequestSchema.parse({
      name: "Rohit Sharma",
      email: "Rohit@Example.COM ",
      password: "securePassword123",
      phone: " +919876543210 ",
    });
    expect(parsed.role).toBe("USER");
    expect(parsed.email).toBe("rohit@example.com");
    expect(parsed.phone).toBe("+919876543210");
  });

  // QM-30: joining a queue needs a phone, so USERs must give one at registration.
  it("requires a phone number when registering as USER", () => {
    const missingPhone = RegisterRequestSchema.safeParse({
      name: "Rohit Sharma",
      email: "rohit@example.com",
      password: "securePassword123",
    });
    expect(missingPhone.success).toBe(false);
    if (!missingPhone.success) {
      expect(missingPhone.error.issues[0]?.path).toEqual(["phone"]);
      expect(missingPhone.error.issues[0]?.message).toBe("Phone number is required to join queues");
    }

    const shortPhone = RegisterRequestSchema.safeParse({
      name: "Rohit Sharma",
      email: "rohit@example.com",
      password: "securePassword123",
      phone: "123",
    });
    expect(shortPhone.success).toBe(false);
    if (!shortPhone.success) {
      expect(shortPhone.error.issues[0]?.message).toMatch(/valid phone number/);
    }
  });

  it("requires organizationName when registering as SERVICE_PROVIDER", () => {
    const missingOrg = RegisterRequestSchema.safeParse({
      name: "Dr. Rohikar",
      email: "dr@rohikar.example",
      password: "securePassword123",
      role: "SERVICE_PROVIDER",
    });
    expect(missingOrg.success).toBe(false);

    const validProvider = RegisterRequestSchema.safeParse({
      name: "Dr. Rohikar",
      email: "dr@rohikar.example",
      password: "securePassword123",
      role: "SERVICE_PROVIDER",
      organizationName: "Dr. Rohikar Clinic",
    });
    // Providers don't join queues, so no phone is required (QM-30 applies to USER only).
    expect(validProvider.success).toBe(true);
  });

  it("validates a profile phone update with the registration phone rule (QM-31)", () => {
    expect(UpdateProfileRequestSchema.parse({ phone: " +919876543210 " })).toEqual({
      phone: "+919876543210",
    });
    const tooShort = UpdateProfileRequestSchema.safeParse({ phone: "123" });
    expect(tooShort.success).toBe(false);
    expect(UpdateProfileRequestSchema.safeParse({}).success).toBe(false);
    expect(UpdateProfileRequestSchema.safeParse({ phone: "+919876543210", role: "SERVICE_PROVIDER" })).toMatchObject({
      success: true,
      data: { phone: "+919876543210" },
    });
  });

  it("describes a profile with nullable phone and organization (QM-31)", () => {
    expect(
      ProfileDtoSchema.parse({
        id: "u_1",
        name: "Rohit",
        email: "rohit@example.com",
        role: "USER",
        phone: null,
        organizationId: null,
        organizationName: null,
      }).phone,
    ).toBeNull();
  });

  // QM-33 (product decision): 10-digit Indian mobiles get +91 added automatically;
  // everything else must already be E.164.
  it.each([
    ["9876543210", "+919876543210"],
    ["98765 43210", "+919876543210"],
    ["98765-43210", "+919876543210"],
    ["(987) 654-3210", "+919876543210"],
    ["09876543210", "+919876543210"],
    ["919876543210", "+919876543210"],
    ["+91 98765 43210", "+919876543210"],
    [" +14155551234 ", "+14155551234"],
    ["+44 20 7946 0958", "+442079460958"],
    ["+44 (0) 20 7946 0958", "+442079460958"],
  ])("normalizes %j to E.164 %s", (input, expected) => {
    expect(PhoneSchema.parse(input)).toBe(expected);
  });

  it.each(["123", "abcdefg", "5876543210", "+0123456789", "+91 98765", "++919876543210", "+1234567890123456"])(
    "rejects %j with a clear message",
    (input) => {
      const res = PhoneSchema.safeParse(input);
      expect(res.success).toBe(false);
      if (!res.success) expect(res.error.issues[0]?.message).toMatch(/valid phone number/);
    },
  );

  it("applies the same phone rule to walk-in and online queue join", () => {
    expect(
      WalkInRequestSchema.parse({
        locationId: "loc_1",
        patientName: "Asha",
        phoneNumber: "98765 43210",
        smsConsent: true,
      }).phoneNumber,
    ).toBe("+919876543210");
    expect(
      JoinQueueRequestSchema.safeParse({ locationId: "loc_1", phoneNumber: "abcdefg", idempotencyKey: "k-123456789" })
        .success,
    ).toBe(false);
  });

  it("validates invite-operator payload", () => {
    const parsed = InviteOperatorRequestSchema.parse({
      locationId: "loc_123",
      name: "Front Desk",
      email: "Desk@Clinic.COM ",
    });
    expect(parsed.email).toBe("desk@clinic.com");
    // QM-67: no shared temporary password; one sent by an older client is dropped.
    expect(
      InviteOperatorRequestSchema.parse({ locationId: "loc_123", name: "Front Desk", email: "d@c.com", temporaryPassword: "x" }),
    ).not.toHaveProperty("temporaryPassword");
  });

  it("validates walk-in intake fields", () => {
    const parsed = WalkInRequestSchema.parse({
      locationId: "loc_123",
      patientName: "Aniket",
      gender: "MALE",
      age: 27,
      phoneNumber: "+919876543210",
      smsConsent: true,
    });
    expect(parsed.smsConsent).toBe(true);
  });

  it("requires idempotencyKey on online queue join", () => {
    const missing = JoinQueueRequestSchema.safeParse({
      locationId: "loc_123",
    });
    expect(missing.success).toBe(false);
  });

  it("validates ServiceLocation create and update payloads", () => {
    const created = CreateLocationRequestSchema.parse({
      name: "Andheri West OPD",
      address: "Mumbai, MH",
    });
    expect(created.timezone).toBe("Asia/Kolkata");
    expect(created.isQueueOpen).toBe(true);
    expect(created.notifyThreshold).toBe(2);

    const emptyUpdate = UpdateLocationRequestSchema.safeParse({});
    expect(emptyUpdate.success).toBe(false);

    const toggle = UpdateLocationRequestSchema.parse({ isQueueOpen: false });
    expect(toggle.isQueueOpen).toBe(false);

    const badTz = CreateLocationRequestSchema.safeParse({
      name: "Mars Clinic",
      timezone: "Mars/Olympus",
    });
    expect(badTz.success).toBe(false);
  });

  // QM-86: the clinic list's query string is bounded before it reaches the database.
  describe("LocationListQuerySchema", () => {
    it("defaults to an unfiltered first page of 20", () => {
      expect(LocationListQuerySchema.parse({})).toEqual({
        q: [],
        limit: 20,
        cursor: undefined,
        openOnly: false,
        mine: false,
        organizationId: undefined,
      });
    });

    it("splits the search into distinct words, as typed", () => {
      expect(LocationListQuerySchema.parse({ q: "  Dental   AAREY Dental " }).q).toEqual(["Dental", "AAREY"]);
      expect(LocationListQuerySchema.parse({ q: "   " }).q).toEqual([]);
    });

    it("refuses a search longer than the cap", () => {
      expect(LocationListQuerySchema.safeParse({ q: "a".repeat(LOCATION_SEARCH_MAX_LENGTH) }).success).toBe(true);
      expect(LocationListQuerySchema.safeParse({ q: "a".repeat(LOCATION_SEARCH_MAX_LENGTH + 1) }).success).toBe(false);
    });

    it("refuses more than 8 different words", () => {
      const words = (count: number) => Array.from({ length: count }, (_, i) => `w${i}`).join(" ");
      expect(LOCATION_SEARCH_MAX_WORDS).toBe(8);
      expect(LocationListQuerySchema.parse({ q: words(8) }).q).toHaveLength(8);
      expect(LocationListQuerySchema.safeParse({ q: words(9) }).success).toBe(false);
      // Repeats are one word.
      expect(LocationListQuerySchema.parse({ q: `${words(8)} w0 w1` }).q).toHaveLength(8);
    });

    it("refuses a NUL character, which the database cannot store or compare", () => {
      expect(LocationListQuerySchema.safeParse({ q: "a\u0000b" }).success).toBe(false);
      expect(LocationListQuerySchema.safeParse({ organizationId: "org\u0000" }).success).toBe(false);
    });

    it("brings the limit into 1..100 and falls back to 20 when unreadable", () => {
      const limit = (value: string) => LocationListQuerySchema.parse({ limit: value }).limit;
      expect(limit("10.7")).toBe(10);
      expect(limit("1000")).toBe(100);
      expect(limit("0")).toBe(1);
      expect(limit("-5")).toBe(1);
      expect(limit("")).toBe(20);
      expect(limit("abc")).toBe(20);
    });

    it("treats only the string true as a set flag, and bounds the cursor", () => {
      expect(LocationListQuerySchema.parse({ openOnly: "true", mine: "1" })).toMatchObject({ openOnly: true, mine: false });
      expect(LocationListQuerySchema.safeParse({ cursor: "x".repeat(1025) }).success).toBe(false);
      expect(LocationListQuerySchema.safeParse({ cursor: "" }).success).toBe(false);
    });
  });

  it("validates health response contract", () => {
    const parsed = HealthResponseSchema.parse({
      status: "ok",
      service: "queue-manager-api",
      version: "0.1.0",
      timestamp: new Date().toISOString(),
    });
    expect(parsed.status).toBe("ok");
  });
});

describe("NewPasswordSchema (QM-100)", () => {
  const messageFor = (password: string) => {
    const result = NewPasswordSchema.safeParse(password);
    return result.success ? null : result.error.issues[0]?.message;
  };

  it("refuses the password from the bug report and other most-used passwords, in any case", () => {
    for (const password of ["12345678", "password", "PASSWORD1", "Password123", "iloveyou", "India@123"]) {
      expect(messageFor(password), password).toBe(PASSWORD_TOO_COMMON_MESSAGE);
    }
  });

  it("refuses one repeated character and straight runs, forwards or backwards", () => {
    for (const password of [
      "aaaaaaaa", "00000000", "23456789", "1234567890", "9876543210", "87654321", "abcdefgh",
      "hgfedcba", "qwertyui", "QWERTYUIOP", "poiuytrewq", "asdfghjkl",
    ]) {
      expect(isTooCommonPassword(password), password).toBe(true);
      expect(messageFor(password), password).toBe(PASSWORD_TOO_COMMON_MESSAGE);
    }
  });

  it("says what is missing when the password is too short", () => {
    expect(messageFor("abc12")).toBe(PASSWORD_TOO_SHORT_MESSAGE);
  });

  it("accepts ordinary passwords that are not on the list", () => {
    for (const password of ["correct-horse-1", "Password123!", "tiffin box monsoon", "12345679x", "qwertyuix"]) {
      expect(messageFor(password), password).toBeNull();
    }
  });

  it("applies to sign-up and to a reset", () => {
    expect(
      RegisterRequestSchema.safeParse({ name: "Asha", email: "asha@example.com", password: "12345678" }).success,
    ).toBe(false);
    expect(
      ResetPasswordRequestSchema.safeParse({ token: "t".repeat(32), newPassword: "12345678" }).success,
    ).toBe(false);
  });
});
