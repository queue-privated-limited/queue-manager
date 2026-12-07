import { afterEach, describe, expect, it, vi } from "vitest";
import { MIN_TOKEN_LENGTH, POST } from "./route";

const TOKEN = "t".repeat(MIN_TOKEN_LENGTH - 6) + "-Token";

const call = (token?: string) =>
  POST(
    new Request("http://localhost/api/v1/health/error-test", {
      method: "POST",
      headers: token === undefined ? {} : { "x-sentry-test-token": token },
    }),
  );

describe("POST /api/v1/health/error-test", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("is not found when no token is configured, even if one is sent", async () => {
    for (const unset of ["", "   "]) {
      vi.stubEnv("SENTRY_TEST_TOKEN", unset);
      expect((await call("anything")).status).toBe(404);
      expect((await call("")).status).toBe(404);
      expect((await call(unset)).status).toBe(404);
    }
  });

  it("treats a token shorter than the minimum as not configured", async () => {
    const short = TOKEN.slice(1);
    vi.stubEnv("SENTRY_TEST_TOKEN", short);
    expect((await call(short)).status).toBe(404);
  });

  it("is not found without the header or with the wrong token", async () => {
    vi.stubEnv("SENTRY_TEST_TOKEN", TOKEN);
    expect((await call()).status).toBe(404);
    expect((await call("x".repeat(TOKEN.length))).status).toBe(404);
    expect((await call(`${TOKEN}-and-more`)).status).toBe(404);
    expect((await call(TOKEN.toUpperCase())).status).toBe(404);
  });

  it("throws an identifiable error when the token matches", async () => {
    vi.stubEnv("SENTRY_TEST_TOKEN", TOKEN);
    await expect(call(TOKEN)).rejects.toThrow(/^Sentry test error \d{4}-\d{2}-\d{2}T/);
  });

  it("ignores spaces around the configured token", async () => {
    vi.stubEnv("SENTRY_TEST_TOKEN", `  ${TOKEN}  `);
    await expect(call(TOKEN)).rejects.toThrow(/^Sentry test error /);
  });
});
