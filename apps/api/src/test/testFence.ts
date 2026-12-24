import { vi, type Mock } from "vitest";
import * as resendModule from "@/lib/email/resend";
import * as prismaModule from "@/lib/prisma";
import * as rateLimitModule from "@/lib/rate-limit";
import { fenced } from "./testFenceCore";

export { fenced, it, whileTestRuns } from "./testFenceCore";

/**
 * A per-test fence for route tests that send many requests (QM-195, shared in QM-198).
 *
 * Vitest doesn't stop a test that times out: it starts the next test while the late test's requests
 * run on, into the next test's database double, email spy and rate limits. Each test declared with
 * this file's `it` runs its body with a signal that aborts when the test ends (passed, failed or
 * timed out). Work started from the body carries that signal however late it runs, so a fenced call
 * from it throws "This request outlived its test, which has ended" instead of touching the next test.
 * (A `test.extend` fixture can't carry the signal: the test body doesn't run in its async context.)
 * Hooks and plain vitest tests run outside any fenced body, so the fence lets their calls through.
 * Work queued for after the response (`after()`, see `after-response.ts`) is always fenced.
 *
 * In a test file:
 *
 *   import { fenced, fenceEmail, fencePrisma, fenceRateLimits, it } from "@/test/testFence";
 *   const loginPost = fenced(login_.POST);   // refuses a late request before any rate limit counts it
 *   beforeEach(() => {
 *     vi.restoreAllMocks();
 *     fenceRateLimits();                     // the real limiter, refusing late calls
 *   });
 *   it("...", async () => {
 *     fencePrisma(db);                       // getPrisma() returns db, refusing late calls
 *     const send = fenceEmail();             // a sendEmail spy that answers { ok: true, id: "email_1" }
 *   });
 *
 * A test that sets its own `getPrisma` or `sendEmail` mock with `vi.spyOn` replaces the fence on it.
 */

/** Makes `getPrisma()` return `db`, refusing a call from a test that has ended. */
export function fencePrisma(db: unknown): void {
  vi.spyOn(prismaModule, "getPrisma").mockImplementation(fenced(() => db as ReturnType<typeof prismaModule.getPrisma>));
}

/**
 * Replaces `sendEmail` with `send` (by default a sent email) and returns the mock that records the
 * emails. A call from a test that has ended is refused before it reaches that mock, so it never
 * shows in the next test's call count.
 */
export function fenceEmail(
  send: typeof resendModule.sendEmail = async () => ({ ok: true, id: "email_1" }),
): Mock<typeof resendModule.sendEmail> {
  const emails = vi.fn(send);
  vi.spyOn(resendModule, "sendEmail").mockImplementation(fenced(emails));
  return emails;
}

// The real limiter, kept before any spy replaces the module's exports.
const { checkRateLimit, refundRateLimit } = rateLimitModule;

/** Keeps the real rate limiter, refusing a call from a test that has ended. Call it after `vi.restoreAllMocks()`. */
export function fenceRateLimits(): void {
  vi.spyOn(rateLimitModule, "checkRateLimit").mockImplementation(fenced(checkRateLimit));
  vi.spyOn(rateLimitModule, "refundRateLimit").mockImplementation(fenced(refundRateLimit));
}
