import { beforeEach, describe, expect, it, vi } from "vitest";
import { signAccessToken } from "@/lib/auth/jwt";
import * as prismaModule from "@/lib/prisma";
import { admitEntry } from "@/lib/queue/lifecycle";
import type { AllocateResult } from "@/lib/queue/token";
import { resetRateLimiterForTests } from "@/lib/rate-limit";
import { POST } from "./walk-in/route";

vi.mock("@/lib/queue/access", () => ({
  verifyLocationStaffAccess: vi.fn(async () => ({
    ok: true,
    location: { id: "loc_1", name: "Andheri West OPD", timezone: "Asia/Kolkata" },
  })),
}));
// QM-188: issuing the token (locks, idempotency replay, duplicate phone, audit, events) is the
// lifecycle module's, covered by lib/queue/token.test.ts and lib/queue/lifecycle.db.test.ts. This route only
// authorizes, parses and maps, so the module is stubbed here.
vi.mock("@/lib/queue/lifecycle", () => ({ admitEntry: vi.fn() }));

const db = { marker: "db" };

const admitted = (replayed: boolean): AllocateResult => ({
  ok: true,
  replayed,
  positionAhead: 2,
  entry: {
    id: "qe_5",
    locationId: "loc_1",
    locationName: "Andheri West OPD",
    patientName: "Meera",
    gender: null,
    age: null,
    tokenNumber: 5,
    queueDate: new Date("2026-12-04T00:00:00.000Z"),
    entryType: "WALK_IN",
    status: "WAITING",
    smsConsent: false,
    notifiedAt: null,
    createdAt: new Date("2026-12-04T10:00:00.000Z"),
  },
});

async function walkIn(body: Record<string, unknown>, staff = "op_1") {
  const { token } = await signAccessToken({ sub: staff, email: "desk@example.com", role: "OPERATOR" });
  return POST(
    new Request("http://localhost/api/v1/queue/walk-in", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ locationId: "loc_1", patientName: "Meera", ...body }),
    }),
  );
}

const admitInput = (call = 0) => vi.mocked(admitEntry).mock.calls[call]![1];

// QM-65: walk-in intake is safe to retry, works without a phone, and flags a reused phone.
describe("POST /queue/walk-in", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetRateLimiterForTests();
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue(db as never);
    vi.mocked(admitEntry).mockResolvedValue(admitted(false));
  });

  it("admits a walk-in for the desk's patient, with the key scoped to the staff member", async () => {
    const res = await walkIn({ phoneNumber: "9876543210", smsConsent: true, gender: "FEMALE", age: 29, idempotencyKey: "intake-abc-123" });
    expect(res.status).toBe(201);
    expect(admitEntry).toHaveBeenCalledWith(db, {
      locationId: "loc_1",
      userId: null,
      patientName: "Meera",
      gender: "FEMALE",
      age: 29,
      phoneNumber: "+919876543210",
      // QM-215: Verify isn't configured here, so no consent is stored (see the test below).
      smsConsent: false,
      entryType: "WALK_IN",
      actorId: "op_1",
      idempotencyKey: "walkin:op_1:intake-abc-123",
      checkDuplicatePhone: true,
    });
  });

  it("answers the new entry with 201 and a replayed retry with 200, without the patient's phone", async () => {
    const first = await walkIn({ idempotencyKey: "intake-abc-123" });
    expect(first.status).toBe(201);
    expect((await first.json()).entry).toEqual({
      id: "qe_5",
      locationId: "loc_1",
      locationName: "Andheri West OPD",
      patientName: "Meera",
      gender: null,
      age: null,
      tokenNumber: 5,
      queueDate: "2026-12-04",
      entryType: "WALK_IN",
      status: "WAITING",
      positionAhead: 2,
      smsConsent: false,
      notifiedAt: null,
      createdAt: "2026-12-04T10:00:00.000Z",
    });

    vi.mocked(admitEntry).mockResolvedValueOnce(admitted(true));
    const retry = await walkIn({ idempotencyKey: "intake-abc-123" });
    expect(retry.status).toBe(200);
  });

  it("scopes keys to the staff member, so two desks never share a token", async () => {
    await walkIn({ idempotencyKey: "intake-same-key" }, "op_1");
    await walkIn({ idempotencyKey: "intake-same-key" }, "op_2");
    expect([admitInput(0).idempotencyKey, admitInput(1).idempotencyKey]).toEqual([
      "walkin:op_1:intake-same-key",
      "walkin:op_2:intake-same-key",
    ]);
  });

  it("keeps older desks (no key) working: no key and no duplicate-phone check", async () => {
    const res = await walkIn({ phoneNumber: "9876543210" });
    expect(res.status).toBe(201);
    expect(admitInput()).toMatchObject({ idempotencyKey: null, checkDuplicatePhone: false });
  });

  it("accepts a walk-in without a phone when alerts are off, stored as an empty phone", async () => {
    const res = await walkIn({ idempotencyKey: "intake-no-phone" });
    expect(res.status).toBe(201);
    expect(admitInput()).toMatchObject({ phoneNumber: "", smsConsent: false, gender: null, age: null });
  });

  // QM-215: a walk-in is texted only after a desk code confirms the phone, so consent is stored, and
  // reported, only where a code can be sent (SMS and Verify) to a phone that can get one.
  it.each([
    ["Verify is configured", "VA123", "9876543210", true],
    ["Verify isn't configured", "", "9876543210", false],
    ["the phone isn't an Indian mobile", "VA123", "+14155551234", false],
  ])("stores and answers a walk-in's consent when %s", async (_case, service, phoneNumber, consent) => {
    vi.stubEnv("TWILIO_ACCOUNT_SID", "AC123");
    vi.stubEnv("TWILIO_API_KEY_SID", "SK123");
    vi.stubEnv("TWILIO_API_KEY_SECRET", "key-secret");
    vi.stubEnv("TWILIO_VERIFY_SERVICE_SID", service);
    vi.mocked(admitEntry).mockImplementationOnce(async (_db, input) => {
      const result = admitted(false);
      return result.ok ? { ...result, entry: { ...result.entry, smsConsent: input.smsConsent } } : result;
    });
    try {
      const res = await walkIn({ phoneNumber, smsConsent: true, idempotencyKey: "intake-consent-1" });
      expect(res.status).toBe(201);
      expect(admitInput().smsConsent).toBe(consent);
      expect((await res.json()).entry.smsConsent).toBe(consent);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("needs a phone to send turn alerts", async () => {
    const res = await walkIn({ smsConsent: true });
    expect(res.status).toBe(400);
    expect(admitEntry).not.toHaveBeenCalled();
  });

  it("flags a phone that already has an active token today, and skips the check when asked", async () => {
    vi.mocked(admitEntry).mockResolvedValueOnce({
      ok: false,
      status: 409,
      code: "DUPLICATE_PHONE",
      message: "Token 4 already has this phone number today",
      details: { tokenNumber: 4 },
    });
    const warned = await walkIn({ phoneNumber: "9876543210", idempotencyKey: "intake-dup-1" });
    expect(warned.status).toBe(409);
    expect(await warned.json()).toEqual({
      error: { code: "DUPLICATE_PHONE", message: "Token 4 already has this phone number today", details: { tokenNumber: 4 } },
    });
    expect(admitInput(0).checkDuplicatePhone).toBe(true);

    const issued = await walkIn({ phoneNumber: "9876543210", idempotencyKey: "intake-dup-1", allowDuplicatePhone: true });
    expect(issued.status).toBe(201);
    expect(admitInput(1).checkDuplicatePhone).toBe(false);
  });

  it("answers a key reused for a different patient with the lifecycle's 409", async () => {
    vi.mocked(admitEntry).mockResolvedValueOnce({
      ok: false,
      status: 409,
      code: "IDEMPOTENCY_KEY_CONFLICT",
      message: "Idempotency key already used for a different request",
    });
    const other = await walkIn({ idempotencyKey: "intake-reused-1", patientName: "Someone Else" });
    expect(other.status).toBe(409);
    expect((await other.json()).error.code).toBe("IDEMPOTENCY_KEY_CONFLICT");
  });
});
