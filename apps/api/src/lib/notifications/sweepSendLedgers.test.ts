import * as Sentry from "@sentry/nextjs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../../../generated/prisma/client";
import { sweepSendLedgersThrottled } from "./phoneVerifyCaps";
import { resetSendCapStateForTests } from "./sendCaps";

vi.mock("@sentry/nextjs", () => ({ captureMessage: vi.fn(), captureException: vi.fn() }));

/** QM-228: the after-response sweep also erases old walk-ins' details, whatever the other sweeps do. */
describe("sweepSendLedgersThrottled", () => {
  const t0 = new Date();
  const fake = (overrides: Record<string, unknown> = {}) => {
    const db = {
      notificationLog: { updateMany: vi.fn(async () => ({ count: 0 })) },
      phoneVerification: { updateMany: vi.fn(async () => ({ count: 0 })), deleteMany: vi.fn(async () => ({ count: 0 })) },
      $queryRaw: vi.fn(async () => [{ erased: 0 }]),
      ...overrides,
    };
    return { db, prisma: db as unknown as PrismaClient };
  };

  beforeEach(() => {
    resetSendCapStateForTests();
    vi.mocked(Sentry.captureException).mockClear();
  });

  it("erases old walk-ins' details at most every 10 minutes per process", async () => {
    const { db, prisma } = fake();
    await sweepSendLedgersThrottled(prisma, t0);
    await sweepSendLedgersThrottled(prisma, new Date(t0.getTime() + 60_000));
    expect(db.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it("reports every sweep that failed, and one failing doesn't stop the walk-in sweep", async () => {
    const ledger = new Error("ledger");
    const walkIns = new Error("walk-ins");
    const { db, prisma } = fake({
      notificationLog: { updateMany: vi.fn().mockRejectedValue(ledger) },
      $queryRaw: vi.fn().mockRejectedValue(walkIns),
    });
    await sweepSendLedgersThrottled(prisma, t0);
    expect(db.phoneVerification.deleteMany).toHaveBeenCalledTimes(1);
    expect(vi.mocked(Sentry.captureException).mock.calls.map(([err]) => err)).toEqual([ledger, walkIns]);
  });
});
