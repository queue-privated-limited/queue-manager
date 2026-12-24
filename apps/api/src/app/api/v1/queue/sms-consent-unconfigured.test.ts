import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signAccessToken } from "@/lib/auth/jwt";
import * as prismaModule from "@/lib/prisma";
import { admitEntry } from "@/lib/queue/lifecycle";
import type { CreateQueueEntryInput } from "@/lib/queue/token";
import { resetRateLimiterForTests } from "@/lib/rate-limit";
import { POST as joinPost } from "./join/route";
import { POST as walkInPost } from "./walk-in/route";

vi.mock("@/lib/queue/access", () => ({
  verifyLocationStaffAccess: vi.fn(async () => ({
    ok: true,
    location: { id: "loc_1", name: "Andheri West OPD", timezone: "Asia/Kolkata" },
  })),
}));
// Issuing the token is the lifecycle module's (lib/queue/lifecycle.db.test.ts). Here it stores what
// the route passes it, so the answer shows the consent that was stored.
vi.mock("@/lib/queue/lifecycle", () => ({ admitEntry: vi.fn() }));

const stored = () => vi.mocked(admitEntry).mock.calls.map(([, input]) => input.smsConsent);

async function request(path: "join" | "walk-in", body: Record<string, unknown>) {
  const role = path === "join" ? "USER" : "OPERATOR";
  const { token } = await signAccessToken({ sub: "u_1", email: "someone@example.com", role });
  const post = path === "join" ? joinPost : walkInPost;
  return post(
    new Request(`http://localhost/api/v1/queue/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    }),
  );
}

const join = () => request("join", { locationId: "loc_1", smsConsent: true, idempotencyKey: "idem-12345678" });
const walkIn = () =>
  request("walk-in", {
    locationId: "loc_1",
    patientName: "Meera",
    phoneNumber: "+919876543210",
    smsConsent: true,
    idempotencyKey: "intake-abc-123",
  });

// QM-212 (QM-72 case 14): consent given while no SMS provider is configured would be used once
// Twilio is turned on, for alerts the visitor agreed to when none could be sent. It isn't stored.
describe("SMS consent while SMS isn't configured (QM-212)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetRateLimiterForTests();
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
      user: {
        findUnique: vi.fn(async () => ({ id: "u_1", name: "Rohit", phone: "+919876543210", phoneVerifiedAt: new Date(), deletedAt: null })),
      },
    } as never);
    vi.mocked(admitEntry).mockImplementation(async (_db, input: CreateQueueEntryInput) => ({
      ok: true,
      replayed: false,
      positionAhead: 0,
      entry: {
        id: "qe_1",
        locationId: input.locationId,
        locationName: "Andheri West OPD",
        patientName: input.patientName,
        gender: null,
        age: null,
        tokenNumber: 1,
        queueDate: new Date("2026-12-18T00:00:00.000Z"),
        entryType: input.entryType,
        status: "WAITING",
        smsConsent: input.smsConsent,
        notifiedAt: null,
        createdAt: new Date("2026-12-18T04:00:00.000Z"),
      },
    }));
  });
  afterEach(() => vi.unstubAllEnvs());

  function production(credentials: boolean) {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("JWT_SECRET", "qm212-test-secret-at-least-32-characters");
    vi.stubEnv("TWILIO_ACCOUNT_SID", credentials ? "AC123" : "");
    vi.stubEnv("TWILIO_API_KEY_SID", credentials ? "SK123" : "");
    vi.stubEnv("TWILIO_API_KEY_SECRET", credentials ? "key-secret" : "");
    vi.stubEnv("TWILIO_SMS_FROM", credentials ? "+15550001111" : "");
  }

  it("stores a join's consent as false in production with no credentials, and answers so", async () => {
    production(false);
    const res = await join();
    expect(res.status).toBe(201);
    expect(stored()).toEqual([false]);
    expect((await res.json()).entry.smsConsent).toBe(false);
  });

  it("stores a walk-in's consent as false in production with no credentials, and answers so", async () => {
    production(false);
    const res = await walkIn();
    expect(res.status).toBe(201);
    expect(stored()).toEqual([false]);
    expect((await res.json()).entry.smsConsent).toBe(false);
  });

  // QM-215: a walk-in is texted only after a desk code, so its consent also needs Verify.
  it("stores a join's consent once SMS is configured, but no walk-in's while Verify isn't", async () => {
    production(true);
    vi.stubEnv("TWILIO_VERIFY_SERVICE_SID", "");
    const joined = await join();
    const walkedIn = await walkIn();
    expect(stored()).toEqual([true, false]);
    expect((await joined.json()).entry.smsConsent).toBe(true);
    expect((await walkedIn.json()).entry.smsConsent).toBe(false);
  });

  it("stores a walk-in's consent once SMS and Verify are configured (QM-215)", async () => {
    production(true);
    vi.stubEnv("TWILIO_VERIFY_SERVICE_SID", "VA123");
    const res = await walkIn();
    expect(stored()).toEqual([true]);
    expect((await res.json()).entry.smsConsent).toBe(true);
  });

  it("stores no consent that wasn't given, configured or not", async () => {
    for (const credentials of [false, true]) {
      production(credentials);
      await request("join", { locationId: "loc_1", smsConsent: false, idempotencyKey: "idem-12345678" });
      await request("walk-in", { locationId: "loc_1", patientName: "Meera", idempotencyKey: "intake-abc-123" });
    }
    expect(stored()).toEqual([false, false, false, false]);
  });
});
