import { beforeEach, describe, expect, it, vi } from "vitest";
import { signAccessToken } from "@/lib/auth/jwt";
import * as prismaModule from "@/lib/prisma";
import { resetRateLimiterForTests } from "@/lib/rate-limit";
import { GET, PATCH } from "./route";

const dbUser = {
  id: "u_1",
  name: "Rohit",
  email: "rohit@example.com",
  role: "USER",
  phone: null as string | null,
  phoneVerifiedAt: null as Date | null,
  deletedAt: null,
  serviceProfile: null,
};

async function bearer(sub = "u_1") {
  const { token } = await signAccessToken({ sub, email: "rohit@example.com", role: "USER" });
  return `Bearer ${token}`;
}

function mockPrisma(user: typeof dbUser | null = dbUser) {
  const tx = {
    // The account's row lock (QM-214: PATCH locks the user before comparing phones).
    $queryRaw: vi.fn(async () => [{ id: "u_1" }]),
    user: {
      findUniqueOrThrow: vi.fn(async () => ({ phone: user?.phone ?? null })),
      update: vi.fn(async ({ data }: { data: { phone: string } }) => ({ ...dbUser, ...data })),
    },
    phoneVerification: { updateMany: vi.fn(async () => ({ count: 0 })) },
    auditLog: { create: vi.fn(async (_args: { data: Record<string, unknown> }) => ({})) },
  };
  const prisma = {
    user: { findUnique: vi.fn(async () => user) },
    $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  vi.spyOn(prismaModule, "getPrisma").mockReturnValue(prisma as never);
  return { prisma, tx };
}

const patch = async (body: unknown, auth?: string) =>
  PATCH(
    new Request("http://localhost/api/v1/auth/me", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", ...(auth ? { Authorization: auth } : {}) },
      body: JSON.stringify(body),
    }),
  );

describe("/api/v1/auth/me profile (QM-31)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    resetRateLimiterForTests();
  });

  it("GET returns the stored profile, including phone and name", async () => {
    mockPrisma({ ...dbUser, phone: "+919876543210" });
    const res = await GET(
      new Request("http://localhost/api/v1/auth/me", { headers: { Authorization: await bearer() } }),
    );
    expect(res.status).toBe(200);
    expect((await res.json()).user).toEqual({
      id: "u_1",
      name: "Rohit",
      email: "rohit@example.com",
      role: "USER",
      phone: "+919876543210",
      // QM-214: not verified until a code is checked.
      phoneVerified: false,
      organizationId: null,
      organizationName: null,
      // QM-81: a visitor has no clinic under review, and never gets a reason or note.
      organizationReviewStatus: null,
    });
  });

  // QM-212: the app hides its alerts switches unless SMS is configured (the provider's own check).
  // QM-222: and names the one text channel alerts use, so its copy promises only that channel.
  it.each([
    // QM-214: phone verification also needs the Verify service, which isn't set here.
    [false, { sms: false, channel: "SMS", phoneVerification: false, walkIn: false }],
    [true, { sms: true, channel: "SMS", phoneVerification: false, walkIn: false }],
  ])("GET says whether SMS alerts can be turned on (credentials set: %s)", async (credentials, alerts) => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("JWT_SECRET", "qm212-test-secret-at-least-32-characters");
    vi.stubEnv("TWILIO_ACCOUNT_SID", credentials ? "AC123" : "");
    vi.stubEnv("TWILIO_API_KEY_SID", credentials ? "SK123" : "");
    vi.stubEnv("TWILIO_API_KEY_SECRET", credentials ? "key-secret" : "");
    vi.stubEnv("TWILIO_SMS_FROM", credentials ? "+15550001111" : "");
    try {
      mockPrisma();
      const res = await GET(
        new Request("http://localhost/api/v1/auth/me", { headers: { Authorization: await bearer() } }),
      );
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.alerts).toEqual(alerts);
      expect(body.user.id).toBe("u_1");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  // QM-215: walk-in alerts need both an SMS provider and Verify, for the desk code. The desk's switch
  // follows this flag, never `sms`, which older apps read.
  it.each([
    ["both", "+15550001111", "VA123", true],
    ["no Verify service", "+15550001111", "", false],
    ["no SMS sender", "", "VA123", false],
  ])("GET says walk-in alerts can be turned on only with SMS and Verify (%s)", async (_case, from, service, walkIn) => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("JWT_SECRET", "qm215-test-secret-at-least-32-characters");
    vi.stubEnv("TWILIO_ACCOUNT_SID", "AC123");
    vi.stubEnv("TWILIO_API_KEY_SID", "SK123");
    vi.stubEnv("TWILIO_API_KEY_SECRET", "key-secret");
    vi.stubEnv("TWILIO_SMS_FROM", from);
    vi.stubEnv("TWILIO_VERIFY_SERVICE_SID", service);
    try {
      mockPrisma();
      const res = await GET(
        new Request("http://localhost/api/v1/auth/me", { headers: { Authorization: await bearer() } }),
      );
      expect((await res.json()).alerts.walkIn).toBe(walkIn);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  // QM-222: the channel comes from TEXT_ALERT_CHANNEL, the setting the dispatcher sends on.
  it.each([
    [undefined, "SMS"],
    ["SMS", "SMS"],
    ["WHATSAPP", "WHATSAPP"],
  ])("GET names the text alert channel (TEXT_ALERT_CHANNEL=%s)", async (setting, channel) => {
    vi.stubEnv("TEXT_ALERT_CHANNEL", setting);
    try {
      mockPrisma();
      const res = await GET(
        new Request("http://localhost/api/v1/auth/me", { headers: { Authorization: await bearer() } }),
      );
      expect(res.status).toBe(200);
      expect((await res.json()).alerts.channel).toBe(channel);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("GET returns 401 for a deleted account", async () => {
    mockPrisma({ ...dbUser, deletedAt: new Date() as never });
    const res = await GET(
      new Request("http://localhost/api/v1/auth/me", { headers: { Authorization: await bearer() } }),
    );
    expect(res.status).toBe(401);
  });

  it("PATCH updates only the caller's own phone and writes an audit entry without the number", async () => {
    const { tx } = mockPrisma();
    const res = await patch({ phone: " +919800001111 ", role: "SERVICE_PROVIDER" }, await bearer());
    expect(res.status).toBe(200);
    expect((await res.json()).user.phone).toBe("+919800001111");
    // QM-214: a new phone isn't verified, and the account's pending codes are closed.
    expect(tx.user.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "u_1" }, data: { phone: "+919800001111", phoneVerifiedAt: null } }),
    );
    expect(tx.phoneVerification.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ userId: "u_1", consumedAt: null, supersededAt: null }) }),
    );
    const audit = tx.auditLog.create.mock.calls[0]![0];
    expect(audit.data).toMatchObject({
      actorId: "u_1",
      action: "PROFILE_PHONE_UPDATED",
      entityId: "u_1",
      metadata: { verificationCleared: true },
    });
    expect(JSON.stringify(audit.data)).not.toContain("919800001111");
  });

  it("PATCH rejects an invalid phone with 400 and saves nothing", async () => {
    const { tx } = mockPrisma();
    const res = await patch({ phone: "123" }, await bearer());
    expect(res.status).toBe(400);
    expect(tx.user.update).not.toHaveBeenCalled();
  });

  it("PATCH returns 401 and saves nothing for a deleted or missing account", async () => {
    for (const user of [{ ...dbUser, deletedAt: new Date() as never }, null]) {
      const { tx } = mockPrisma(user);
      expect((await patch({ phone: "+919800001111" }, await bearer())).status).toBe(401);
      expect(tx.user.update).not.toHaveBeenCalled();
    }
  });

  it("PATCH is rate limited per user, even when X-Forwarded-For rotates", async () => {
    mockPrisma();
    const auth = await bearer();
    const statuses: number[] = [];
    // Rotating X-Forwarded-For must not grant fresh buckets.
    for (let i = 0; i < 11; i++) {
      const res = await PATCH(
        new Request("http://localhost/api/v1/auth/me", {
          method: "PATCH",
          headers: { "Content-Type": "application/json", Authorization: auth, "X-Forwarded-For": `10.0.0.${i}` },
          body: JSON.stringify({ phone: "+919800001111" }),
        }),
      );
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 10).every((s) => s === 200)).toBe(true);
    expect(statuses[10]).toBe(429);
  });

  it("PATCH requires authentication", async () => {
    mockPrisma();
    expect((await patch({ phone: "+919800001111" })).status).toBe(401);
  });
});
