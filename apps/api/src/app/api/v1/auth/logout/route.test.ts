import { beforeEach, describe, expect, vi } from "vitest";
import { fenced, fencePrisma, fenceRateLimits, it } from "@/test/testFence";
import { hashToken } from "@/lib/auth/password";
import { resetRateLimiterForTests } from "@/lib/rate-limit";
import * as route_ from "./route";

// QM-198: these tests send many requests, so each is fenced (see test/testFence.ts): a request that
// outlives its test, as one from a timed-out test does, is refused before it reaches the next test.
const POST = fenced(route_.POST);

function mockPrisma(count = 1) {
  const updateMany = vi.fn(async (_args: unknown) => ({ count }));
  fencePrisma({ refreshToken: { updateMany } } as never);
  return { updateMany };
}

const logout = (body: unknown, ip = "203.0.113.20") =>
  POST(
    new Request("http://localhost/api/v1/auth/logout", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": ip },
      body: JSON.stringify(body),
    }),
  );

// QM-82: signing out revokes the refresh token on the server, not only on the device.
describe("POST /api/v1/auth/logout", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    resetRateLimiterForTests();
    fenceRateLimits();
  });

  it("revokes the presented refresh token by its hash", async () => {
    const { updateMany } = mockPrisma();
    const token = "r".repeat(64);
    const res = await logout({ refreshToken: token });
    expect(res.status).toBe(204);
    expect(updateMany).toHaveBeenCalledWith({
      where: { tokenHash: hashToken(token), revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
  });

  it("answers the same for unknown or already-revoked tokens (idempotent, reveals nothing)", async () => {
    mockPrisma(0);
    expect((await logout({ refreshToken: "u".repeat(64) })).status).toBe(204);
  });

  it("rejects a malformed body", async () => {
    const { updateMany } = mockPrisma();
    expect((await logout({})).status).toBe(400);
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("is rate limited per client", async () => {
    mockPrisma();
    const statuses: number[] = [];
    for (let i = 0; i < 31; i++) statuses.push((await logout({ refreshToken: "r".repeat(64) })).status);
    expect(statuses.slice(0, 30).every((s) => s === 204)).toBe(true);
    expect(statuses[30]).toBe(429);
  });
});
