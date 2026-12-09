import { beforeEach, describe, expect, it, vi } from "vitest";
import { signAccessToken } from "@/lib/auth/jwt";
import { getLocationQueueDate } from "@/lib/queue/date";
import * as prismaModule from "@/lib/prisma";
import { dispatchCalledNotification } from "@/lib/notifications/dispatcher";
import { resetRateLimiterForTests } from "@/lib/rate-limit";
import { dropAfterTasks, runAfterTasks } from "@/test/after-response";
import { PATCH } from "./[id]/status/route";

vi.mock("@/lib/queue/access", () => ({
  verifyLocationStaffAccess: vi.fn(async () => ({
    ok: true,
    location: { id: "loc_1", name: "Andheri West OPD", timezone: "Asia/Kolkata" },
  })),
}));
vi.mock("@/lib/notifications/dispatcher", () => ({
  dispatchTurnApproachingNotifications: vi.fn(async () => undefined),
  dispatchCalledNotification: vi.fn(async () => ({ channels: [] })),
}));
vi.mock("@/lib/queue/events", () => ({ publishQueueUpdate: vi.fn() }));

type Existing = {
  status: string;
  queueDate: Date;
  completedAt: Date | null;
  notifiedAt?: Date | null;
  updatedAt?: Date;
  userId?: string | null;
  anonymizedAt?: Date | null;
};

function mockDb(existing: Existing, opts: { otherActive?: boolean; claimed?: number; maxToken?: number } = {}) {
  const updateMany = vi.fn(async (_args: { data: Record<string, unknown> }) => ({ count: opts.claimed ?? 1 }));
  const findFirst = vi.fn(async () => (opts.otherActive ? { id: "qe_other" } : null));
  const queryRaw = vi.fn(async () => [{ id: "loc_1" }]);
  const auditCreate = vi.fn(async (_args: { data: Record<string, unknown> }) => ({}));
  const row = {
    id: "qe_1",
    locationId: "loc_1",
    patientName: "Rohit",
    gender: null,
    age: null,
    tokenNumber: 7,
    entryType: "ONLINE",
    notes: null,
    createdAt: new Date(),
    notifiedAt: null,
    updatedAt: new Date(),
    userId: null,
    anonymizedAt: null,
    ...existing,
  };
  const tx = {
    queueEntry: {
      updateMany,
      findFirst,
      aggregate: vi.fn(async () => ({ _max: { tokenNumber: opts.maxToken ?? 12 } })),
      findUnique: vi.fn(async () => ({ ...row, status: "UPDATED" })),
    },
    auditLog: { create: auditCreate },
    $queryRaw: queryRaw,
  };
  vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
    queueEntry: { findUnique: vi.fn(async () => ({ ...row })) },
    $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
  } as never);
  return { updateMany, auditCreate, findFirst, queryRaw };
}

async function patch(body: unknown) {
  const { token } = await signAccessToken({ sub: "op_1", email: "desk@example.com", role: "OPERATOR" });
  return PATCH(
    new Request("http://localhost/api/v1/queue/qe_1/status", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: "qe_1" }) },
  );
}

const TODAY = () => getLocationQueueDate("Asia/Kolkata");

// QM-64: mistakes at the desk can be undone the same day, and every reversal is audited.
describe("PATCH /queue/:id/status undo and remove", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetRateLimiterForTests();
  });

  it("brings a no-show back to waiting today, audited as a reversal", async () => {
    const { updateMany, auditCreate } = mockDb({ status: "NO_SHOW", queueDate: TODAY(), completedAt: null });
    const res = await patch({ status: "WAITING" });
    expect(res.status).toBe(200);
    expect(updateMany.mock.calls[0]![0].data).toMatchObject({ status: "WAITING" });
    expect(auditCreate.mock.calls[0]![0].data).toMatchObject({
      action: "QUEUE_STATUS_REVERSED",
      metadata: { from: "NO_SHOW", to: "WAITING" },
    });
  });

  it("brings back someone who was already alerted as NOTIFIED, so their ticket still says their turn is near", async () => {
    const { updateMany } = mockDb({ status: "NO_SHOW", queueDate: TODAY(), completedAt: null, notifiedAt: new Date() });
    const res = await patch({ status: "WAITING" });
    expect(res.status).toBe(200);
    expect(updateMany.mock.calls[0]![0].data).toMatchObject({ status: "NOTIFIED" });
  });

  it("refuses to reopen an earlier day's entry", async () => {
    const { updateMany } = mockDb({ status: "NO_SHOW", queueDate: new Date("2020-01-01T00:00:00.000Z"), completedAt: null });
    const res = await patch({ status: "WAITING" });
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("NOT_TODAY");
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("reopens a just-completed visit and clears its completion time", async () => {
    const { updateMany } = mockDb({ status: "COMPLETED", queueDate: TODAY(), completedAt: new Date(Date.now() - 60_000) });
    const res = await patch({ status: "IN_PROGRESS" });
    expect(res.status).toBe(200);
    expect(updateMany.mock.calls[0]![0].data).toMatchObject({ status: "IN_PROGRESS", completedAt: null });
  });

  it("refuses to reopen a visit completed too long ago", async () => {
    mockDb({ status: "COMPLETED", queueDate: TODAY(), completedAt: new Date(Date.now() - 60 * 60_000) });
    const res = await patch({ status: "IN_PROGRESS" });
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("UNDO_WINDOW_PASSED");
  });

  it("removes an entry made by mistake, keeping the reason in the audit log", async () => {
    const { updateMany, auditCreate } = mockDb({ status: "WAITING", queueDate: TODAY(), completedAt: null });
    const res = await patch({ status: "CANCELLED", reason: "Entered twice" });
    expect(res.status).toBe(200);
    expect(updateMany.mock.calls[0]![0].data).toMatchObject({ status: "CANCELLED" });
    expect(auditCreate.mock.calls[0]![0].data).toMatchObject({
      action: "QUEUE_ENTRY_REMOVED_BY_STAFF",
      metadata: { from: "WAITING", to: "CANCELLED", reason: "Entered twice" },
    });
  });
  it("audits reopening a completed visit as a reversal", async () => {
    const { auditCreate } = mockDb({ status: "COMPLETED", queueDate: TODAY(), completedAt: new Date(Date.now() - 60_000) });
    await patch({ status: "IN_PROGRESS" });
    expect(auditCreate.mock.calls[0]![0].data).toMatchObject({
      action: "QUEUE_STATUS_REVERSED",
      metadata: { from: "COMPLETED", to: "IN_PROGRESS" },
    });
  });

  it("undoes a mis-tapped Start back to NOTIFIED when the visitor had been alerted", async () => {
    const { updateMany, queryRaw } = mockDb({ status: "IN_PROGRESS", queueDate: TODAY(), completedAt: null, notifiedAt: new Date() });
    const res = await patch({ status: "WAITING", expectedStatus: "IN_PROGRESS" });
    expect(res.status).toBe(200);
    expect(updateMany.mock.calls[0]![0].data).toMatchObject({ status: "NOTIFIED" });
    // Active to active: no location lock or duplicate check needed.
    expect(queryRaw).not.toHaveBeenCalled();
  });

  it("refuses a stale undo when the entry moved on at another desk", async () => {
    const { updateMany } = mockDb({ status: "COMPLETED", queueDate: TODAY(), completedAt: new Date() });
    const res = await patch({ status: "WAITING", expectedStatus: "IN_PROGRESS" });
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("STATUS_CHANGED");
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("reports STATUS_CHANGED when a concurrent update wins the race", async () => {
    const { auditCreate } = mockDb({ status: "IN_PROGRESS", queueDate: TODAY(), completedAt: null }, { claimed: 0 });
    const res = await patch({ status: "WAITING" });
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("STATUS_CHANGED");
    expect(auditCreate).not.toHaveBeenCalled();
  });

  it("won't bring a visitor back if they've since rejoined (no two live tickets)", async () => {
    const { updateMany, queryRaw } = mockDb(
      { status: "NO_SHOW", queueDate: TODAY(), completedAt: null, userId: "u_1" },
      { otherActive: true },
    );
    const res = await patch({ status: "WAITING", expectedStatus: "NO_SHOW" });
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("ALREADY_IN_QUEUE");
    expect(queryRaw).toHaveBeenCalled();
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("refuses the original place after the 30-minute bring-back window", async () => {
    const { updateMany } = mockDb({
      status: "NO_SHOW",
      queueDate: TODAY(),
      completedAt: null,
      updatedAt: new Date(Date.now() - 31 * 60_000),
    });
    const res = await patch({ status: "WAITING" });
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("BRING_BACK_WINDOW_PASSED");
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("adds a late no-show to the end of the line with a new token, alerted again later", async () => {
    const { updateMany, auditCreate } = mockDb(
      { status: "NO_SHOW", queueDate: TODAY(), completedAt: null, notifiedAt: new Date(), updatedAt: new Date(Date.now() - 45 * 60_000) },
      { maxToken: 12 },
    );
    const res = await patch({ status: "WAITING", placement: "end" });
    expect(res.status).toBe(200);
    expect(updateMany.mock.calls[0]![0].data).toMatchObject({ status: "WAITING", tokenNumber: 13, notifiedAt: null });
    expect(auditCreate.mock.calls[0]![0].data).toMatchObject({
      action: "QUEUE_STATUS_REVERSED",
      metadata: { from: "NO_SHOW", to: "WAITING", placement: "end", fromTokenNumber: 7, tokenNumber: 13 },
    });
  });

  it("won't reopen a deleted visitor's anonymized entry", async () => {
    const { updateMany } = mockDb({ status: "NO_SHOW", queueDate: TODAY(), completedAt: null, anonymizedAt: new Date() });
    const res = await patch({ status: "WAITING", expectedStatus: "NO_SHOW" });
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("INVALID_TRANSITION");
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("only accepts a removal reason when removing", async () => {
    mockDb({ status: "WAITING", queueDate: TODAY(), completedAt: null });
    const res = await patch({ status: "IN_PROGRESS", reason: "nope" });
    expect(res.status).toBe(400);
  });

  it("only accepts end-of-line placement when bringing back a no-show", async () => {
    mockDb({ status: "IN_PROGRESS", queueDate: TODAY(), completedAt: null });
    const res = await patch({ status: "WAITING", placement: "end" });
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("INVALID_TRANSITION");
  });
});

// QM-68: Start on a waiting ticket is a call, stamped and followed by "it's your turn". Undoing it
// and starting again is a new call; reopening a visit or undoing a no-show is not.
describe("PATCH /queue/:id/status and the your-turn signal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetRateLimiterForTests();
    dropAfterTasks();
  });

  it.each(["WAITING", "NOTIFIED"])("stamps a Start from %s as a call and sends the your-turn message for it", async (from) => {
    const { updateMany } = mockDb({ status: from, queueDate: TODAY(), completedAt: null });
    const res = await patch({ status: "IN_PROGRESS" });
    expect(res.status).toBe(200);
    const data = updateMany.mock.calls[0]![0].data as { status: string; calledAt: Date };
    expect(data.status).toBe("IN_PROGRESS");
    expect(data.calledAt).toBeInstanceOf(Date);

    await runAfterTasks();
    expect(dispatchCalledNotification).toHaveBeenCalledTimes(1);
    expect(dispatchCalledNotification).toHaveBeenCalledWith(expect.anything(), "qe_1", data.calledAt);
  });

  it.each([
    { from: "COMPLETED", completedAt: new Date(Date.now() - 60_000) },
    { from: "NO_SHOW", completedAt: null },
  ])("does not signal again when $from goes back to IN_PROGRESS", async ({ from, completedAt }) => {
    const { updateMany } = mockDb({ status: from, queueDate: TODAY(), completedAt });
    expect((await patch({ status: "IN_PROGRESS" })).status).toBe(200);
    expect(updateMany.mock.calls[0]![0].data).not.toHaveProperty("calledAt");
    await runAfterTasks();
    expect(dispatchCalledNotification).not.toHaveBeenCalled();
  });

  it("undoing a call keeps its time and sends nothing", async () => {
    const { updateMany } = mockDb({ status: "IN_PROGRESS", queueDate: TODAY(), completedAt: null });
    expect((await patch({ status: "WAITING" })).status).toBe(200);
    expect(updateMany.mock.calls[0]![0].data).not.toHaveProperty("calledAt");
    await runAfterTasks();
    expect(dispatchCalledNotification).not.toHaveBeenCalled();
  });

  it("sends nothing when another desk changed the ticket first", async () => {
    mockDb({ status: "WAITING", queueDate: TODAY(), completedAt: null }, { claimed: 0 });
    expect((await patch({ status: "IN_PROGRESS" })).status).toBe(409);
    await runAfterTasks();
    expect(dispatchCalledNotification).not.toHaveBeenCalled();
  });
});
