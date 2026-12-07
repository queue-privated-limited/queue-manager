import { beforeEach, describe, expect, it, vi } from "vitest";
import { signAccessToken } from "@/lib/auth/jwt";
import { getLocationQueueDate } from "@/lib/queue/date";
import * as prismaModule from "@/lib/prisma";
import { resetRateLimiterForTests } from "@/lib/rate-limit";
import { POST as callNext } from "../queue/call-next/route";
import { PATCH as patchStatus } from "../queue/[id]/status/route";

/**
 * QM-69: Insights has no `calledAt` column to read. `fetchInsightTotals` takes a visit's call time
 * from the audit rows the desk routes write: rows with `entityType: "QueueEntry"`, the entry's id
 * in `entityId`, and the move in `metadata.from` / `metadata.to`. These tests fail if either route
 * stops writing that shape, which would otherwise quietly empty the wait and visit averages.
 */
vi.mock("@/lib/queue/access", () => ({
  verifyLocationStaffAccess: vi.fn(async () => ({
    ok: true,
    location: { id: "loc_1", name: "Andheri West OPD", timezone: "Asia/Kolkata" },
  })),
}));
vi.mock("@/lib/queue/expire", () => ({ expireStaleEntries: vi.fn(async () => ({ expired: 0 })) }));
vi.mock("@/lib/notifications/dispatcher", () => ({ dispatchTurnApproachingNotifications: vi.fn(async () => undefined) }));
vi.mock("@/lib/queue/events", () => ({ publishQueueUpdate: vi.fn() }));

const entry = (status: string, notifiedAt: Date | null = null) => ({
  id: "qe_1",
  locationId: "loc_1",
  patientName: "Rohit",
  gender: null,
  age: null,
  tokenNumber: 7,
  queueDate: getLocationQueueDate("Asia/Kolkata"),
  entryType: "ONLINE",
  status,
  notes: null,
  notifiedAt,
  completedAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  userId: null,
  anonymizedAt: null,
});

function mockDb(existing: ReturnType<typeof entry>) {
  const auditCreate = vi.fn(async (_args: { data: Record<string, unknown> }) => ({}));
  const tx = {
    $queryRaw: vi.fn(async () => [{ id: "loc_1" }]),
    queueEntry: {
      findFirst: vi.fn(async () => ({ id: existing.id, status: existing.status })),
      updateMany: vi.fn(async () => ({ count: 1 })),
      findUnique: vi.fn(async () => ({ ...existing })),
      aggregate: vi.fn(async () => ({ _max: { tokenNumber: 12 } })),
    },
    auditLog: { create: auditCreate },
  };
  vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
    queueEntry: { findUnique: vi.fn(async () => ({ ...existing })) },
    $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
  } as never);
  return auditCreate;
}

async function request(method: string, path: string, body: unknown) {
  const { token } = await signAccessToken({ sub: "op_1", email: "desk@example.com", role: "OPERATOR" });
  return new Request(`http://localhost/api/v1${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
}

describe("status-change audit rows that Insights reads (QM-69)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetRateLimiterForTests();
  });

  it.each([["WAITING"], ["NOTIFIED"]])("call-next records the call of a %s entry", async (from) => {
    const auditCreate = mockDb(entry(from));
    const res = await callNext(await request("POST", "/queue/call-next", { locationId: "loc_1" }));
    expect(res.status).toBe(200);
    expect(auditCreate).toHaveBeenCalledTimes(1);
    expect(auditCreate.mock.calls[0]![0].data).toMatchObject({
      entityType: "QueueEntry",
      entityId: "qe_1",
      metadata: { from, to: "IN_PROGRESS" },
    });
  });

  it.each([
    // A call: Start from the line, or a no-show seen when they turn up.
    { from: "WAITING", status: "IN_PROGRESS", to: "IN_PROGRESS" },
    { from: "NOTIFIED", status: "IN_PROGRESS", to: "IN_PROGRESS" },
    { from: "NO_SHOW", status: "IN_PROGRESS", to: "IN_PROGRESS" },
    // Moves that end a call, so a later Start is the one that counts.
    { from: "IN_PROGRESS", status: "WAITING", to: "WAITING" },
    { from: "IN_PROGRESS", status: "WAITING", to: "NOTIFIED", notified: true },
    { from: "IN_PROGRESS", status: "NO_SHOW", to: "NO_SHOW" },
    { from: "WAITING", status: "NO_SHOW", to: "NO_SHOW" },
    { from: "NO_SHOW", status: "WAITING", to: "WAITING" },
    { from: "NO_SHOW", status: "WAITING", placement: "end", to: "WAITING" },
  ])("the status route records $from to $to", async ({ from, status, to, notified, placement }) => {
    const auditCreate = mockDb(entry(from, notified ? new Date() : null));
    const res = await patchStatus(
      await request("PATCH", "/queue/qe_1/status", { status, ...(placement ? { placement } : {}) }),
      { params: Promise.resolve({ id: "qe_1" }) },
    );
    expect(res.status).toBe(200);
    expect(auditCreate).toHaveBeenCalledTimes(1);
    expect(auditCreate.mock.calls[0]![0].data).toMatchObject({
      entityType: "QueueEntry",
      entityId: "qe_1",
      metadata: { from, to },
    });
  });
});
