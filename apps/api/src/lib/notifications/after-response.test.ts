import * as Sentry from "@sentry/nextjs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { runAfterTasks } from "@/test/after-response";
import { notifyCalledAfterResponse, notifyTurnApproachingAfterResponse } from "./after-response";
import { dispatchCalledNotification, dispatchTurnApproachingNotifications } from "./dispatcher";
import { sweepRecipientHashes } from "./textAlertGuard";

vi.mock("@sentry/nextjs", () => ({ captureException: vi.fn(), captureMessage: vi.fn() }));
vi.mock("./dispatcher", () => ({
  dispatchTurnApproachingNotifications: vi.fn(),
  dispatchCalledNotification: vi.fn(),
}));
vi.mock("./textAlertGuard", () => ({ sweepRecipientHashes: vi.fn() }));

const prisma = {} as never;
const queueDate = new Date("2026-12-18T00:00:00.000Z");

/**
 * QM-213: recipient hashes are erased by a sweep that runs after every alert dispatch, also one
 * that failed, and a failing sweep is reported without failing anything.
 */
describe("the recipient-hash sweep after alert dispatches", () => {
  beforeEach(() => {
    vi.mocked(dispatchTurnApproachingNotifications).mockReset().mockResolvedValue({ notifiedCount: 0, entryIds: [] });
    vi.mocked(dispatchCalledNotification).mockReset().mockResolvedValue({ channels: [] });
    vi.mocked(sweepRecipientHashes).mockReset().mockResolvedValue(0);
    vi.mocked(Sentry.captureException).mockClear();
  });

  it("runs after a turn-approaching dispatch and after a called dispatch", async () => {
    notifyTurnApproachingAfterResponse(prisma, "loc_1", queueDate);
    notifyCalledAfterResponse(prisma, "qe_1", queueDate);
    expect(sweepRecipientHashes).not.toHaveBeenCalled();

    await runAfterTasks();

    expect(sweepRecipientHashes).toHaveBeenCalledTimes(2);
    expect(sweepRecipientHashes).toHaveBeenCalledWith(prisma);
  });

  it("still runs when the dispatch throws, and both failures are reported, never thrown", async () => {
    const dispatchError = new Error("dispatch failed");
    const sweepError = new Error("sweep failed");
    vi.mocked(dispatchTurnApproachingNotifications).mockRejectedValue(dispatchError);
    vi.mocked(dispatchCalledNotification).mockRejectedValue(dispatchError);
    vi.mocked(sweepRecipientHashes).mockRejectedValue(sweepError);
    notifyTurnApproachingAfterResponse(prisma, "loc_1", queueDate);
    notifyCalledAfterResponse(prisma, "qe_1", queueDate);

    await expect(runAfterTasks()).resolves.toBeUndefined();

    expect(sweepRecipientHashes).toHaveBeenCalledTimes(2);
    expect(Sentry.captureException).toHaveBeenCalledWith(dispatchError);
    expect(Sentry.captureException).toHaveBeenCalledWith(sweepError);
    expect(Sentry.captureException).toHaveBeenCalledTimes(4);
  });
});
