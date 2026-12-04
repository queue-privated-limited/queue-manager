import { afterEach, describe, expect, it, vi } from "vitest";
import { signAccessToken, verifyAccessToken } from "./jwt";
import { generateOpaqueToken, hashPassword, hashToken, verifyPassword } from "./password";
import { requireAuth, requireRole } from "./rbac";
import { checkRateLimit, resetRateLimiterForTests } from "../rate-limit";

describe("password & token helpers", () => {
  it("hashes and verifies passwords with scrypt", async () => {
    const hash = await hashPassword("SuperSecret123!");
    expect(hash).toContain(":");
    expect(await verifyPassword("SuperSecret123!", hash)).toBe(true);
    expect(await verifyPassword("WrongPassword", hash)).toBe(false);
  });

  it("produces deterministic SHA-256 hashes for opaque tokens", () => {
    const token = generateOpaqueToken();
    expect(token.length).toBe(64);
    expect(hashToken(token)).toBe(hashToken(token));
    expect(hashToken(token)).not.toBe(token);
  });
});

describe("JWT & RBAC guards", () => {
  it("signs and verifies an access token", async () => {
    const { token, expiresIn } = await signAccessToken({
      sub: "user_1",
      email: "rohit@example.com",
      role: "USER",
      organizationId: null,
    });
    expect(expiresIn).toBe(900);

    const verified = await verifyAccessToken(token);
    expect(verified.sub).toBe("user_1");
    expect(verified.role).toBe("USER");
  });

  describe("in production", () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    // render.yaml, docker-compose and .env.example all provide JWT_SECRET.
    it("signs with the JWT_SECRET env var that deploy configs provide", async () => {
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("JWT_SECRET", "prod-secret-at-least-32-bytes-long!!");

      const { token } = await signAccessToken({
        sub: "user_1",
        email: "rohit@example.com",
        role: "USER",
      });
      expect((await verifyAccessToken(token)).sub).toBe("user_1");
    });

    it("refuses to sign when JWT_SECRET is missing", async () => {
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("JWT_SECRET", "");

      await expect(
        signAccessToken({ sub: "user_1", email: "rohit@example.com", role: "USER" }),
      ).rejects.toThrow("JWT_SECRET must be set in production");
    });
  });

  it("rejects missing or invalid Bearer tokens with 401", async () => {
    const req = new Request("http://localhost/api/v1/auth/me");
    const res = await requireAuth(req);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.response.status).toBe(401);
  });

  it("enforces allowed roles with 403", async () => {
    const { token } = await signAccessToken({
      sub: "user_1",
      email: "rohit@example.com",
      role: "USER",
    });
    const req = new Request("http://localhost/api/v1/auth/invite-operator", {
      headers: { Authorization: `Bearer ${token}` },
    });

    const denied = await requireRole(req, ["SERVICE_PROVIDER"]);
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.response.status).toBe(403);

    const allowed = await requireRole(req, ["USER", "OPERATOR"]);
    expect(allowed.ok).toBe(true);
  });
});

describe("rate limiter", () => {
  it("blocks requests exceeding limit within window", () => {
    resetRateLimiterForTests();
    expect(checkRateLimit("test-ip", 2, 60_000).allowed).toBe(true);
    expect(checkRateLimit("test-ip", 2, 60_000).allowed).toBe(true);
    expect(checkRateLimit("test-ip", 2, 60_000).allowed).toBe(false);
  });
});
