import * as Sentry from "@sentry/nextjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CAP_LOCK_ORDER,
  lockCapKey,
  readCapEnv,
  reportBudgetSpent,
  resetSendCapStateForTests,
  shouldSweepNow,
  SWEEP_INTERVAL_MS,
} from "./sendCaps";

vi.mock("@sentry/nextjs", () => ({ captureMessage: vi.fn() }));

// QM-213, shared with QM-214 (ADR-008 decision 5).
describe("send cap machinery", () => {
  beforeEach(() => {
    resetSendCapStateForTests();
    vi.mocked(Sentry.captureMessage).mockClear();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("locks the namespaced key in the two-key class 213", async () => {
    const queryRaw = vi.fn().mockResolvedValue([]);
    await lockCapKey({ $queryRaw: queryRaw } as never, "otp:global");
    const [strings, key] = queryRaw.mock.calls[0]!;
    expect((strings as string[]).join("?")).toBe("SELECT 1 AS locked FROM pg_advisory_xact_lock(213, hashtext(?))");
    expect(key).toBe("otp:global");
    expect(CAP_LOCK_ORDER).toEqual(["global", "organization", "account", "recipient"]);
  });

  it("reads a cap, its default, or 0 for anything that isn't a whole number", () => {
    expect(readCapEnv({}, "X_CAP", 5)).toBe(5);
    expect(readCapEnv({ X_CAP: "12" }, "X_CAP", 5)).toBe(12);
    expect(readCapEnv({ X_CAP: "twelve" }, "X_CAP", 5)).toBe(0);
    // Read on every send: still 0 each time, reported once per variable.
    expect(readCapEnv({ X_CAP: "twelve" }, "X_CAP", 5)).toBe(0);
    expect(readCapEnv({ Y_CAP: "-1" }, "Y_CAP", 5)).toBe(0);
    expect(Sentry.captureMessage).toHaveBeenCalledTimes(2);
  });

  it("keeps the budget's own name in its tag whatever tags the caller passes", () => {
    reportBudgetSpent("text-alert", { budget: "spoofed", channel: "SMS" }, new Date("2026-12-18T01:00:00.000Z"));
    expect(vi.mocked(Sentry.captureMessage).mock.calls[0]![1]).toMatchObject({ tags: { budget: "text-alert", channel: "SMS" } });
  });

  it("reports a spent global budget once per process per UTC day, with fixed tags only", () => {
    const morning = new Date("2026-12-18T01:00:00.000Z");
    reportBudgetSpent("text-alert", { channel: "SMS", kind: "CALLED" }, morning);
    reportBudgetSpent("text-alert", { channel: "SMS", kind: "APPROACHING" }, new Date("2026-12-18T23:00:00.000Z"));
    // Another budget is reported on its own.
    reportBudgetSpent("otp", {}, morning);
    expect(Sentry.captureMessage).toHaveBeenCalledTimes(2);
    expect(Sentry.captureMessage).toHaveBeenCalledWith("Global send budget reached", {
      level: "error",
      tags: { budget: "text-alert", channel: "SMS", kind: "CALLED" },
      fingerprint: ["send-budget-spent", "text-alert"],
    });

    reportBudgetSpent("text-alert", { channel: "SMS", kind: "CALLED" }, new Date("2026-12-19T00:00:01.000Z"));
    expect(Sentry.captureMessage).toHaveBeenCalledTimes(3);
  });

  it("lets the sweep run at most once every 10 minutes per process", () => {
    const t0 = new Date("2026-12-18T10:00:00.000Z");
    expect(shouldSweepNow(t0)).toBe(true);
    expect(shouldSweepNow(new Date(t0.getTime() + SWEEP_INTERVAL_MS - 1))).toBe(false);
    expect(shouldSweepNow(new Date(t0.getTime() + SWEEP_INTERVAL_MS))).toBe(true);
  });
});
