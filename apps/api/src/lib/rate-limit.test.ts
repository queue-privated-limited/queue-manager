import { afterEach, describe, expect, it, vi } from "vitest";
import {
  bucketCountForTests,
  checkRateLimit,
  getClientIp,
  refundRateLimit,
  resetRateLimiterForTests,
} from "./rate-limit";

const req = (headers: Record<string, string>) => new Request("http://localhost/api/v1/x", { headers });

describe("getClientIp (QM-34)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  // Measured on Render (behind Cloudflare): client-supplied X-Forwarded-For entries are kept
  // on the left, while CF-Connecting-IP always holds the real client (Cloudflare rejects
  // requests that try to set it).
  it("uses the trusted CF-Connecting-IP and ignores a spoofed X-Forwarded-For", () => {
    expect(
      getClientIp(
        req({
          "x-forwarded-for": "6.6.6.6, 7.7.7.7,152.58.46.248, 172.70.219.144, 10.28.62.74",
          "cf-connecting-ip": "152.58.46.248",
        }),
      ),
    ).toBe("152.58.46.248");
  });

  it("never falls back to X-Forwarded-For or X-Real-IP", () => {
    expect(getClientIp(req({ "x-forwarded-for": "6.6.6.6", "x-real-ip": "6.6.6.6" }))).toBe("unknown");
  });

  it("honours TRUSTED_CLIENT_IP_HEADER for hosts behind a different proxy", () => {
    vi.stubEnv("TRUSTED_CLIENT_IP_HEADER", "X-Real-IP");
    expect(getClientIp(req({ "x-real-ip": "203.0.113.9", "cf-connecting-ip": "6.6.6.6" }))).toBe("203.0.113.9");
  });

  it("rejects a malformed trusted value instead of using it", () => {
    expect(getClientIp(req({ "cf-connecting-ip": "6.6.6.6, 7.7.7.7" }))).toBe("unknown");
    expect(getClientIp(req({ "cf-connecting-ip": "not-an-ip" }))).toBe("unknown");
    expect(getClientIp(req({ "cf-connecting-ip": "2001:db8::1" }))).toBe("2001:db8:0:0::/64");
  });
});

describe("getClientIp IPv6 handling (QM-34)", () => {
  it("keys IPv6 clients on their /64, since one host usually controls the whole prefix", () => {
    const a = getClientIp(req({ "cf-connecting-ip": "2001:db8:abcd:12:1::1" }));
    const b = getClientIp(req({ "cf-connecting-ip": "2001:0db8:abcd:0012:ffff:ffff:ffff:fffe" }));
    expect(a).toBe("2001:db8:abcd:12::/64");
    expect(b).toBe(a);
    expect(getClientIp(req({ "cf-connecting-ip": "2001:db8:abcd:13::1" }))).not.toBe(a);
    expect(getClientIp(req({ "cf-connecting-ip": "::1" }))).toBe("0:0:0:0::/64");
  });

  it("treats IPv4-mapped IPv6 as the IPv4 address", () => {
    expect(getClientIp(req({ "cf-connecting-ip": "::ffff:203.0.113.9" }))).toBe("203.0.113.9");
  });
});

describe("refundRateLimit (QM-34)", () => {
  afterEach(() => {
    resetRateLimiterForTests();
  });

  it("gives back a reserved slot so outcomes that shouldn't count don't use the budget", () => {
    resetRateLimiterForTests();
    for (let i = 0; i < 3; i++) expect(checkRateLimit("r", 3, 60_000).allowed).toBe(true);
    expect(checkRateLimit("r", 3, 60_000).allowed).toBe(false);
    refundRateLimit("r");
    expect(checkRateLimit("r", 3, 60_000).allowed).toBe(true);
    refundRateLimit("missing"); // no-op for unknown keys
  });
});

describe("checkRateLimit bucket eviction (QM-34)", () => {
  afterEach(() => {
    vi.useRealTimers();
    resetRateLimiterForTests();
  });

  it("evicts expired buckets so rotating keys can't grow memory without bound", () => {
    vi.useFakeTimers();
    resetRateLimiterForTests();
    for (let i = 0; i < 1000; i++) checkRateLimit(`k:${i}`, 5, 1_000);
    expect(bucketCountForTests()).toBe(1000);

    vi.advanceTimersByTime(61_000); // past every window and the sweep interval
    checkRateLimit("k:new", 5, 1_000);
    expect(bucketCountForTests()).toBe(1);
  });
});
