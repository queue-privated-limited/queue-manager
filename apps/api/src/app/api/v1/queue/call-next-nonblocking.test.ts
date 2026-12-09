import { beforeEach, describe, expect, it, vi } from "vitest";
import { signAccessToken } from "@/lib/auth/jwt";
import * as dispatcherModule from "@/lib/notifications/dispatcher";
import * as prismaModule from "@/lib/prisma";
import { resetRateLimiterForTests } from "@/lib/rate-limit";
import { pendingAfterTasks, runAfterTasks } from "@/test/after-response";
import { POST as callNextPost } from "./call-next/route";

vi.mock("@/lib/queue/expire", () => ({
  expireStaleEntries: vi.fn(async () => ({ expired: 0 })),
  expireLocationEntries: vi.fn(async () => ({ expired: 0 })),
}));

const QUEUE_DAY = new Date("2026-12-04T00:00:00.000Z");

async function callNext(opts: { claimed?: number } = {}) {
  const { token } = await signAccessToken({
    sub: "sp_1",
    email: "owner@clinic.example",
    role: "SERVICE_PROVIDER",
    organizationId: "org_1",
  });
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ id: "loc_1" }]),
    queueEntry: {
      findFirst: vi.fn().mockResolvedValue({ id: "qe_2", status: "WAITING" }),
      updateMany: vi.fn().mockResolvedValue({ count: opts.claimed ?? 1 }),
      findUnique: vi.fn().mockResolvedValue({
        id: "qe_2",
        locationId: "loc_1",
        patientName: "Meera",
        gender: "FEMALE",
        age: 29,
        tokenNumber: 2,
        queueDate: QUEUE_DAY,
        entryType: "WALK_IN",
        status: "IN_PROGRESS",
        notes: null,
        notifiedAt: null,
        completedAt: null,
        createdAt: new Date("2026-12-04T12:10:00.000Z"),
      }),
    },
    auditLog: { create: vi.fn().mockResolvedValue({ id: "aud_1" }) },
  };
  const prisma = {
    serviceLocation: {
      findFirst: vi.fn().mockResolvedValue({
        id: "loc_1",
        organizationId: "org_1",
        name: "OPD Counter 1",
        timezone: "Asia/Kolkata",
        deletedAt: null,
      }),
    },
    $transaction: vi.fn(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
  };
  vi.spyOn(prismaModule, "getPrisma").mockReturnValue(prisma as never);

  const response = callNextPost(
    new Request("http://localhost/api/v1/queue/call-next", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ locationId: "loc_1" }),
    }),
  );
  return { response, prisma, tx };
}

// QM-70: the desk must not wait on SMS, WhatsApp and push providers.
describe("POST /api/v1/queue/call-next and turn alerts", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    resetRateLimiterForTests();
  });

  it("responds while the alert providers are still sending", async () => {
    // Providers that never answer: before QM-70 the response waited on them.
    const dispatch = vi
      .spyOn(dispatcherModule, "dispatchTurnApproachingNotifications")
      .mockReturnValue(new Promise(() => undefined));

    const { response, prisma } = await callNext();
    const res = await response;

    expect(res.status).toBe(200);
    expect((await res.json()).entry).toMatchObject({ id: "qe_2", status: "IN_PROGRESS" });
    // Nothing is sent until the response has gone out.
    expect(dispatch).not.toHaveBeenCalled();
    // The "2 ahead" alerts for the line, and "it's your turn" for the ticket called (QM-68).
    expect(pendingAfterTasks()).toBe(2);

    void runAfterTasks();
    expect(dispatch).toHaveBeenCalledWith(prisma, "loc_1", QUEUE_DAY);
  });

  // QM-68: the call gets its own time, and "it's your turn" is sent for exactly that call.
  it("stamps the call and sends the your-turn message for it after the response", async () => {
    vi.spyOn(dispatcherModule, "dispatchTurnApproachingNotifications").mockResolvedValue({
      notifiedCount: 0,
      entryIds: [],
    });
    const called = vi.spyOn(dispatcherModule, "dispatchCalledNotification").mockResolvedValue({ channels: [] });

    const { response, prisma, tx } = await callNext();
    expect((await response).status).toBe(200);
    expect(called).not.toHaveBeenCalled();

    const claim = tx.queueEntry.updateMany.mock.calls[0]![0] as { data: { status: string; calledAt: Date } };
    expect(claim.data.status).toBe("IN_PROGRESS");
    expect(claim.data.calledAt).toBeInstanceOf(Date);

    await runAfterTasks();
    expect(called).toHaveBeenCalledTimes(1);
    expect(called).toHaveBeenCalledWith(prisma, "qe_2", claim.data.calledAt);
  });

  it("sends no your-turn message when another desk claimed the ticket first", async () => {
    const called = vi.spyOn(dispatcherModule, "dispatchCalledNotification").mockResolvedValue({ channels: [] });

    const { response, tx } = await callNext({ claimed: 0 });
    expect((await response).status).toBe(409);
    expect(tx.queueEntry.updateMany).toHaveBeenCalledTimes(1);

    await runAfterTasks();
    expect(called).not.toHaveBeenCalled();
  });

  it("still succeeds when sending the alerts fails afterwards", async () => {
    vi.spyOn(dispatcherModule, "dispatchTurnApproachingNotifications").mockRejectedValue(
      new Error("provider down"),
    );

    const { response } = await callNext();
    expect((await response).status).toBe(200);
    await expect(runAfterTasks()).resolves.toBeUndefined();
  });
});
