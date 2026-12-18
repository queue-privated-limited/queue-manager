import { beforeEach, describe, expect, it as plainIt, vi, type MockInstance } from "vitest";
import { getPrisma } from "@/lib/prisma";
import { sendEmail } from "@/lib/email/resend";
import { bucketCountForTests, checkRateLimit, refundRateLimit, resetRateLimiterForTests } from "@/lib/rate-limit";
import { pendingAfterTasks, queueAfterTask } from "./after-response";
import { fenced, fenceEmail, fencePrisma, fenceRateLimits, it, whileTestRuns } from "./testFence";

/**
 * QM-198: a pair of tests in a fixed order. The first leaves a request running when it ends, the way
 * a test that times out does (vitest starts the next test while the late one's requests run on);
 * the second lets that request go on and checks it reached nothing: not the route, the database,
 * the email spy, the rate limiter or the queue of `after()` work.
 */
describe("the per-test fence (QM-198)", () => {
  let route: ReturnType<typeof vi.fn<(request: Request) => Promise<Response>>>;
  let db: { calls: number };
  let send: MockInstance<typeof sendEmail>;

  beforeEach(() => {
    vi.restoreAllMocks();
    resetRateLimiterForTests();
    route = vi.fn(async () => new Response(null, { status: 204 }));
    db = { calls: 0 };
    fencePrisma(db);
    send = fenceEmail();
    fenceRateLimits();
  });

  /** Opened by the second test; the first test's leftover request waits on it. */
  let releaseLeftover!: () => void;
  const leftoverMayRun = new Promise<void>((resolve) => (releaseLeftover = resolve));
  /** What each step of the leftover request did once it ran: "ran" or the error it got. */
  let leftover: Promise<Record<string, string>>;
  /** The first test's route, which its leftover request tries to call again. */
  let firstRoute: typeof route;

  it("leaves a request running when it ends", async () => {
    firstRoute = route;
    const guardedRoute = fenced(route);
    const attempt = async (step: () => unknown) => {
      try {
        await step();
        return "ran";
      } catch (error) {
        return (error as Error).message;
      }
    };
    // Started in this test and not awaited, so it carries this test's signal past its end.
    leftover = (async () => {
      await leftoverMayRun;
      return {
        route: await attempt(() => guardedRoute(new Request("http://localhost/api/v1/locations"))),
        getPrisma: await attempt(() => getPrisma()),
        sendEmail: await attempt(() => sendEmail({ to: "a@example.com", subject: "s", text: "t", html: "h" })),
        checkRateLimit: await attempt(() => checkRateLimit("leftover", 5, 60_000)),
        refundRateLimit: await attempt(() => refundRateLimit("leftover")),
        after: await attempt(() => queueAfterTask(() => undefined)),
      };
    })();
    // While the test runs, the same calls go through.
    expect((await guardedRoute(new Request("http://localhost/api/v1/locations"))).status).toBe(204);
    expect(getPrisma()).toBe(db);
  });

  it("refuses everything the previous test's leftover request tries", async () => {
    // Runs only after the first test, in this order.
    expect(leftover).toBeDefined();
    releaseLeftover();
    const ended = "This request outlived its test, which has ended";
    expect(await leftover).toEqual({
      route: ended,
      getPrisma: ended,
      sendEmail: ended,
      checkRateLimit: ended,
      refundRateLimit: ended,
      after: ended,
    });
    // Nothing saw it: not the first test's route (whose history this test's vi.restoreAllMocks()
    // cleared, so a call now could only be the leftover's), nor anything of this test's.
    expect(firstRoute).not.toHaveBeenCalled();
    expect(route).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(bucketCountForTests()).toBe(0);
    expect(pendingAfterTasks()).toBe(0);

    // This test's own calls go through.
    expect(getPrisma()).toBe(db);
    expect(await sendEmail({ to: "b@example.com", subject: "s", text: "t", html: "h" })).toEqual({ ok: true, id: "email_1" });
    expect(checkRateLimit("own", 5, 60_000).allowed).toBe(true);
    expect(bucketCountForTests()).toBe(1);
  });

  // Hooks and unfenced tests run outside any fenced test body, so the fence lets them through.
  plainIt("lets calls from outside a fenced test through", () => {
    expect(() => whileTestRuns()).not.toThrow();
    expect(getPrisma()).toBe(db);
  });
});
