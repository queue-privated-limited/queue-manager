import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

// The test setup stubs this module for every other test; here the real one is under test.
vi.unmock("@/lib/auth/breachedPassword");
const { isBreachedPassword, PWNED_RANGE_URL } = await import("./breachedPassword");

const PASSWORD = "Password123!";
const SHA1 = createHash("sha1").update(PASSWORD, "utf8").digest("hex").toUpperCase();
const PREFIX = SHA1.slice(0, 5);
const SUFFIX = SHA1.slice(5);

function rangeResponse(lines: string[], status = 200): Response {
  return new Response(lines.join("\r\n"), { status });
}

describe("isBreachedPassword (QM-100)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("sends only the first 5 characters of the hash, with padding, and a time limit", async () => {
    const fetchImpl = vi.fn(async () => rangeResponse([]));
    await isBreachedPassword(PASSWORD, fetchImpl as unknown as typeof fetch);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${PWNED_RANGE_URL}${PREFIX}`);
    expect(url).not.toContain(SUFFIX);
    expect(url).not.toContain(PASSWORD);
    expect((init.headers as Record<string, string>)["Add-Padding"]).toBe("true");
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("is true when the suffix is listed with a count", async () => {
    const fetchImpl = vi.fn(async () =>
      rangeResponse(["0018A45C4D1DEF81644B54AB7F969B88D65:3", `${SUFFIX}:20412`]),
    );
    await expect(isBreachedPassword(PASSWORD, fetchImpl as unknown as typeof fetch)).resolves.toBe(true);
  });

  it("is false when the suffix is absent, or only a padding line with count 0", async () => {
    const absent = vi.fn(async () => rangeResponse(["0018A45C4D1DEF81644B54AB7F969B88D65:3"]));
    await expect(isBreachedPassword(PASSWORD, absent as unknown as typeof fetch)).resolves.toBe(false);
    const padding = vi.fn(async () => rangeResponse([`${SUFFIX}:0`]));
    await expect(isBreachedPassword(PASSWORD, padding as unknown as typeof fetch)).resolves.toBe(false);
  });

  it("fails open, with a warning, when the service errors, is unreachable or times out", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const unavailable = vi.fn(async () => rangeResponse([], 503));
    await expect(isBreachedPassword(PASSWORD, unavailable as unknown as typeof fetch)).resolves.toBe(false);
    const unreachable = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    await expect(isBreachedPassword(PASSWORD, unreachable as unknown as typeof fetch)).resolves.toBe(false);
    const timedOut = vi.fn(async () => {
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    });
    await expect(isBreachedPassword(PASSWORD, timedOut as unknown as typeof fetch)).resolves.toBe(false);
    expect(warn).toHaveBeenCalledTimes(3);
    for (const [message] of warn.mock.calls) expect(String(message)).not.toContain(PASSWORD);
  });
});
