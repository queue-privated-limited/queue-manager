import { beforeEach, describe, expect, it, vi } from "vitest";
import { signAccessToken } from "@/lib/auth/jwt";
import { hashPassword } from "@/lib/auth/password";
import { resetRateLimiterForTests } from "@/lib/rate-limit";
import * as prismaModule from "@/lib/prisma";
import { POST as registerPost } from "./register/route";
import { POST as loginPost } from "./login/route";
import { POST as forgotPost } from "./forgot-password/route";
import * as resendModule from "@/lib/email/resend";
import { POST as refreshPost } from "./refresh/route";
import { POST as resetPost } from "./reset-password/route";
import { POST as inviteOperatorPost } from "./invite-operator/route";
import { GET as meGet } from "./me/route";

describe("Auth & RBAC API routes", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    resetRateLimiterForTests();
  });

  it("blocks OPERATOR self-registration at validation boundary", async () => {
    const req = new Request("http://localhost/api/v1/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Attacker",
        email: "attacker@example.com",
        password: "Password123!",
        role: "OPERATOR",
      }),
    });

    const res = await registerPost(req);
    expect(res.status).toBe(400);
  });

  it("rejects USER registration without a phone number (QM-30)", async () => {
    const res = await registerPost(
      new Request("http://localhost/api/v1/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "No Phone",
          email: "nophone@example.com",
          password: "Password123!",
          role: "USER",
        }),
      }),
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.details.fieldErrors.phone).toContain(
      "Phone number is required to join queues",
    );
  });

  // QM-34: per-account login limits must stop brute force without letting an attacker lock
  // a victim out. Only failures count, keyed on (account, client IP), plus a looser
  // account-wide backstop for guessing spread across many IPs.
  const loginAs = (email: string, password: string, ip: string) =>
    loginPost(
      new Request("http://localhost/api/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": ip },
        body: JSON.stringify({ email, password }),
      }),
    );

  async function mockLoginUser() {
    const passwordHash = await hashPassword("Password123!");
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
      user: {
        findUnique: vi.fn(async ({ where }: { where: { email: string } }) =>
          where.email === "victim@example.com"
            ? { id: "u_v", name: "Victim", email: "victim@example.com", passwordHash, role: "USER", deletedAt: null, serviceProfile: null }
            : null,
        ),
      },
      refreshToken: { create: vi.fn().mockResolvedValue({ id: "rt_1" }) },
    } as never);
  }

  it("locks an attacker's IP after 10 failed logins for an account, but not the victim's", async () => {
    await mockLoginUser();
    const attacker: number[] = [];
    for (let i = 0; i < 11; i++) attacker.push((await loginAs("victim@example.com", `guess-${i}`, "203.0.113.66")).status);
    expect(attacker.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(attacker[10]).toBe(429);
    // The real owner, from their own IP, still logs in.
    expect((await loginAs("victim@example.com", "Password123!", "198.51.100.7")).status).toBe(200);
  });

  it("does not let a concurrent burst of guesses exceed the per-(account, IP) cap", async () => {
    await mockLoginUser();
    const statuses = await Promise.all(
      Array.from({ length: 20 }, (_, i) => loginAs("victim@example.com", `burst-${i}`, "203.0.113.77")),
    );
    expect(statuses.filter((r) => r.status === 401)).toHaveLength(10);
    expect(statuses.filter((r) => r.status === 429)).toHaveLength(10);
  });

  it("does not count successful logins against the account", async () => {
    await mockLoginUser();
    for (let i = 0; i < 12; i++) {
      expect((await loginAs("victim@example.com", "Password123!", "198.51.100.7")).status).toBe(200);
    }
  });

  it("caps distributed guessing at the account-wide backstop, the same for unknown emails", async () => {
    await mockLoginUser();
    for (const email of ["victim@example.com", "nobody@example.com"]) {
      const statuses: number[] = [];
      for (let i = 0; i < 101; i++) {
        statuses.push((await loginAs(email, `guess-${i}`, `203.0.${Math.floor(i / 250)}.${(i % 250) + 1}`)).status);
      }
      expect(statuses.slice(0, 100).every((s) => s === 401)).toBe(true);
      expect(statuses[100]).toBe(429);
    }
  }, 30_000); // ~200 real scrypt password checks

  it("silently stops sending resets past the per-account cap (same generic 200, no lockout signal)", async () => {
    const create = vi.fn().mockResolvedValue({});
    const db = {
      $queryRaw: vi.fn().mockResolvedValue([]),
      user: {
        findUnique: vi
          .fn()
          .mockResolvedValue({ id: "u_v", name: "Victim", email: "victim@example.com", deletedAt: null }),
      },
      passwordResetToken: { create },
      $transaction: vi.fn(async (work: (tx: unknown) => Promise<unknown>) => work(db)),
    };
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue(db as never);
    const previousWebAppUrl = process.env.WEB_APP_URL;
    process.env.WEB_APP_URL = "https://app.example.com";
    const send = vi.spyOn(resendModule, "sendEmail").mockResolvedValue({ ok: true });
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      const res = await forgotPost(
        new Request("http://localhost/api/v1/auth/forgot-password", {
          method: "POST",
          headers: { "Content-Type": "application/json", "CF-Connecting-IP": `203.0.113.${i + 1}` },
          body: JSON.stringify({ email: "  Victim@Example.com " }),
        }),
      );
      statuses.push(res.status);
    }
    expect(statuses.every((s) => s === 200)).toBe(true);
    expect(create).toHaveBeenCalledTimes(5);
    await new Promise((r) => setTimeout(r, 0));
    expect(send).toHaveBeenCalledTimes(5);
    if (previousWebAppUrl === undefined) delete process.env.WEB_APP_URL;
    else process.env.WEB_APP_URL = previousWebAppUrl;
  });

  it("rejects invite-operator for non-SERVICE_PROVIDER roles", async () => {
    const { token } = await signAccessToken({
      sub: "user_1",
      email: "user@example.com",
      role: "USER",
    });

    const req = new Request("http://localhost/api/v1/auth/invite-operator", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        locationId: "loc_1",
        name: "Desk",
        email: "desk@example.com",
      }),
    });

    const res = await inviteOperatorPost(req);
    expect(res.status).toBe(403);
  });

  it("returns authenticated user on GET /api/v1/auth/me", async () => {
    const { token } = await signAccessToken({
      sub: "sp_1",
      email: "dr@rohikar.example",
      role: "SERVICE_PROVIDER",
      organizationId: "org_1",
    });

    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
      user: {
        findUnique: vi.fn().mockResolvedValue({
          id: "sp_1",
          name: "Dr. Rohikar",
          email: "dr@rohikar.example",
          role: "SERVICE_PROVIDER",
          phone: null,
          deletedAt: null,
          serviceProfile: { organizationId: "org_1", organization: { name: "Rohikar Clinic" } },
        }),
      },
    } as never);

    const req = new Request("http://localhost/api/v1/auth/me", {
      headers: { Authorization: `Bearer ${token}` },
    });

    const res = await meGet(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.user.role).toBe("SERVICE_PROVIDER");
    expect(body.user.organizationId).toBe("org_1");
    expect(body.user.organizationName).toBe("Rohikar Clinic");
  });

  it("authenticates valid credentials on POST /api/v1/auth/login", async () => {
    const passwordHash = await hashPassword("Password123!");
    const mockPrisma = {
      user: {
        findUnique: vi.fn().mockResolvedValue({
          id: "u_1",
          name: "Rohit",
          email: "rohit@example.com",
          passwordHash,
          role: "USER",
          deletedAt: null,
          serviceProfile: null,
        }),
      },
      refreshToken: {
        create: vi.fn().mockResolvedValue({ id: "rt_1" }),
      },
    };
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue(
      mockPrisma as unknown as ReturnType<typeof prismaModule.getPrisma>,
    );

    const req = new Request("http://localhost/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "rohit@example.com",
        password: "Password123!",
      }),
    });

    const res = await loginPost(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.user.email).toBe("rohit@example.com");
    expect(body.tokens.accessToken).toBeTruthy();
    expect(body.tokens.refreshToken).toBeTruthy();
  });

  it("detects refresh token reuse and revokes all user sessions", async () => {
    const updateManyMock = vi
      .fn()
      .mockResolvedValueOnce({ count: 0 }) // already revoked -> triggers reuse branch
      .mockResolvedValueOnce({ count: 2 }); // revokes all user sessions

    const mockPrisma = {
      refreshToken: {
        findUnique: vi.fn().mockResolvedValue({
          id: "rt_1",
          userId: "u_1",
          revokedAt: new Date(Date.now() - 1000),
          expiresAt: new Date(Date.now() + 60_000),
          user: {
            id: "u_1",
            name: "Rohit",
            email: "rohit@example.com",
            role: "USER",
            deletedAt: null,
            serviceProfile: null,
          },
        }),
      },
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({ refreshToken: { updateMany: updateManyMock } }),
      ),
    };
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue(
      mockPrisma as unknown as ReturnType<typeof prismaModule.getPrisma>,
    );

    const req = new Request("http://localhost/api/v1/auth/refresh", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refreshToken: "a".repeat(32) }),
    });

    const res = await refreshPost(req);
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error.code).toBe("REFRESH_TOKEN_REUSED");
    expect(updateManyMock).toHaveBeenCalledTimes(2);
  });

  it("rejects concurrent reset-password replay atomically", async () => {
    const mockPrisma = {
      passwordResetToken: {
        findUnique: vi.fn().mockResolvedValue({
          id: "prt_1",
          userId: "u_1",
          usedAt: null,
          expiresAt: new Date(Date.now() + 60_000),
          user: { id: "u_1", deletedAt: null },
        }),
      },
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $queryRaw: vi.fn().mockResolvedValue([]),
          passwordResetToken: {
            updateMany: vi.fn().mockResolvedValue({ count: 0 }),
          },
        }),
      ),
    };
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue(
      mockPrisma as unknown as ReturnType<typeof prismaModule.getPrisma>,
    );

    const req = new Request("http://localhost/api/v1/auth/reset-password", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token: "b".repeat(32),
        newPassword: "NewSecurePassword123!",
      }),
    });

    const res = await resetPost(req);
    expect(res.status).toBe(400);
  });

  // QM-56 review: once a reset succeeds, every other outstanding link for the account dies too.
  it("invalidates the user's other reset links and revokes sessions on a successful reset", async () => {
    const tokenUpdateMany = vi
      .fn()
      .mockResolvedValueOnce({ count: 1 }) // claim this link
      .mockResolvedValueOnce({ count: 2 }); // retire the rest
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([]),
      passwordResetToken: { updateMany: tokenUpdateMany },
      user: { update: vi.fn().mockResolvedValue({}) },
      refreshToken: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    };
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
      passwordResetToken: {
        findUnique: vi.fn().mockResolvedValue({
          id: "prt_1",
          userId: "u_1",
          usedAt: null,
          expiresAt: new Date(Date.now() + 60_000),
          user: { id: "u_1", deletedAt: null },
        }),
      },
      $transaction: vi.fn(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
    } as never);

    const res = await resetPost(
      new Request("http://localhost/api/v1/auth/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: "c".repeat(32), newPassword: "NewSecurePassword123!" }),
      }),
    );
    expect(res.status).toBe(200);
    expect(tokenUpdateMany).toHaveBeenNthCalledWith(2, {
      where: { userId: "u_1", usedAt: null },
      data: { usedAt: expect.any(Date) },
    });
    expect(tx.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { userId: "u_1", revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
  });
});
