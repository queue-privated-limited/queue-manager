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

async function callNext() {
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
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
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
  return { response, prisma };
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
    expect(pendingAfterTasks()).toBe(1);

    void runAfterTasks();
    expect(dispatch).toHaveBeenCalledWith(prisma, "loc_1", QUEUE_DAY);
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
