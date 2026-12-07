import { afterEach, describe, expect, it, vi } from "vitest";
import { POST } from "./route";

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
    vi.stubEnv("SENTRY_TEST_TOKEN", "");
    expect((await call("anything")).status).toBe(404);
    expect((await call("")).status).toBe(404);
  });

  it("is not found without the header or with the wrong token", async () => {
    vi.stubEnv("SENTRY_TEST_TOKEN", "right-token");
    expect((await call()).status).toBe(404);
    expect((await call("wrong-token")).status).toBe(404);
    expect((await call("right-token-and-more")).status).toBe(404);
  });

  it("throws an identifiable error when the token matches", async () => {
    vi.stubEnv("SENTRY_TEST_TOKEN", "right-token");
    await expect(call("right-token")).rejects.toThrow(/^Sentry test error \d{4}-\d{2}-\d{2}T/);
  });
});
