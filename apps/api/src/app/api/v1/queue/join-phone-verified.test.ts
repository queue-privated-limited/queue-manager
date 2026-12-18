import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signAccessToken } from "@/lib/auth/jwt";
import * as prismaModule from "@/lib/prisma";
import { admitEntry } from "@/lib/queue/lifecycle";
import type { CreateQueueEntryInput } from "@/lib/queue/token";
import { resetRateLimiterForTests } from "@/lib/rate-limit";
import { POST as joinPost } from "./join/route";

// Issuing the token is the lifecycle module's; here it records what the route passes it.
vi.mock("@/lib/queue/lifecycle", () => ({ admitEntry: vi.fn() }));

const ACCOUNT_PHONE = "+919876543210";

function account(phoneVerifiedAt: Date | null, phone: string | null = ACCOUNT_PHONE) {
  vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
    user: { findUnique: vi.fn(async () => ({ id: "u_1", name: "Rohit", phone, phoneVerifiedAt, deletedAt: null })) },
  } as never);
}

async function join(body: Record<string, unknown>) {
  const { token } = await signAccessToken({ sub: "u_1", email: "rohit@example.com", role: "USER" });
  return joinPost(
    new Request("http://localhost/api/v1/queue/join", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ locationId: "loc_1", idempotencyKey: "idem-12345678", ...body }),
    }),
  );
}

const admitted = () => vi.mocked(admitEntry).mock.calls.map(([, input]) => input);

// QM-214, ADR-008 decision 3: join takes the phone from the account, never from the body, and alerts
// need the account's phone verified.
describe("POST /queue/join and the verified phone (QM-214)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetRateLimiterForTests();
    vi.mocked(admitEntry).mockImplementation(async (_db, input: CreateQueueEntryInput) => ({
      ok: true,
      replayed: false,
      positionAhead: 0,
      entry: {
        id: "qe_1", locationId: "loc_1", locationName: "OPD", patientName: input.patientName, tokenNumber: 1,
        queueDate: new Date("2026-12-19T00:00:00.000Z"), entryType: "ONLINE" as const, status: "WAITING" as const,
        smsConsent: input.smsConsent, notifiedAt: null, createdAt: new Date("2026-12-19T04:00:00.000Z"),
      },
    }));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("ignores body.phoneNumber: the ticket keeps the account's phone", async () => {
    account(new Date());
    const res = await join({ phoneNumber: "+919000000001", smsConsent: true });
    expect(res.status).toBe(201);
    expect(admitted()[0]).toMatchObject({ phoneNumber: ACCOUNT_PHONE, smsConsent: true });
  });

  it("still asks for a phone on the account, even when the body names one", async () => {
    account(null, null);
    const res = await join({ phoneNumber: "+919000000001" });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: { code: "PHONE_REQUIRED" } });
    expect(admitEntry).not.toHaveBeenCalled();
  });

  it("refuses alerts for an unverified phone with 400 PHONE_NOT_VERIFIED, before anything is written", async () => {
    account(null);
    const res = await join({ smsConsent: true });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe("PHONE_NOT_VERIFIED");
    expect(body.error.message).toBe("Verify your phone on the Profile tab to get text alerts, or join without them.");
    expect(admitEntry).not.toHaveBeenCalled();
  });

  it("joins an unverified phone without alerts", async () => {
    account(null);
    expect((await join({ smsConsent: false })).status).toBe(201);
    expect(admitted()[0]).toMatchObject({ smsConsent: false, phoneNumber: ACCOUNT_PHONE });
  });

  it("can't refuse while SMS isn't configured: no consent is stored then (QM-212)", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("JWT_SECRET", "qm214-test-secret-at-least-32-characters");
    account(null);
    expect((await join({ smsConsent: true })).status).toBe(201);
    expect(admitted()[0]).toMatchObject({ smsConsent: false });
  });
});
