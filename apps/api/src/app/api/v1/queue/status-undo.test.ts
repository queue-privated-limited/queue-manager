import { beforeEach, describe, expect, it, vi } from "vitest";
import { signAccessToken } from "@/lib/auth/jwt";
import * as prismaModule from "@/lib/prisma";
import { verifyLocationStaffAccess } from "@/lib/queue/access";
import { findEntryToMove, moveEntry, type MovableEntry } from "@/lib/queue/lifecycle";
import { resetRateLimiterForTests } from "@/lib/rate-limit";
import { PATCH } from "./[id]/status/route";

const LOCATION = { id: "loc_1", name: "Andheri West OPD", timezone: "Asia/Kolkata" };

vi.mock("@/lib/queue/access", () => ({
  verifyLocationStaffAccess: vi.fn(async () => ({ ok: true, location: LOCATION })),
}));
// QM-188: the move itself (rules, locks, claim, audit, events) is the lifecycle module's, tested
// against Postgres in lib/queue/lifecycle.db.test.ts. This route only finds, authorizes and maps.
vi.mock("@/lib/queue/lifecycle", () => ({
  findEntryToMove: vi.fn(),
  moveEntry: vi.fn(),
}));

const EXISTING = {
  id: "qe_1",
  locationId: "loc_1",
  status: "NO_SHOW",
  notes: null,
  completedAt: null,
  queueDate: new Date("2026-12-04T00:00:00.000Z"),
  notifiedAt: null,
  updatedAt: new Date(),
  userId: null,
  tokenNumber: 7,
  anonymizedAt: null,
} as unknown as MovableEntry;

const MOVED = {
  id: "qe_1",
  locationId: "loc_1",
  patientName: "Rohit",
  gender: "MALE",
  age: 34,
  tokenNumber: 7,
  queueDate: new Date("2026-12-04T00:00:00.000Z"),
  entryType: "ONLINE",
  status: "COMPLETED",
  notes: "Rx issued",
  notifiedAt: new Date("2026-12-04T09:00:00.000Z"),
  completedAt: new Date("2026-12-04T10:00:00.000Z"),
  createdAt: new Date("2026-12-04T08:00:00.000Z"),
};

const db = { marker: "db" };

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

describe("PATCH /queue/:id/status maps the lifecycle's move to HTTP", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetRateLimiterForTests();
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue(db as never);
    vi.mocked(findEntryToMove).mockResolvedValue(EXISTING);
    vi.mocked(moveEntry).mockResolvedValue({ ok: true, entry: MOVED } as never);
  });

  it("answers 404 ENTRY_NOT_FOUND for an unknown entry, without moving anything", async () => {
    vi.mocked(findEntryToMove).mockResolvedValueOnce(null);
    const res = await patch({ status: "IN_PROGRESS" });
    expect(res.status).toBe(404);
    expect((await res.json()).error.code).toBe("ENTRY_NOT_FOUND");
    expect(findEntryToMove).toHaveBeenCalledWith(db, "qe_1");
    expect(moveEntry).not.toHaveBeenCalled();
  });

  it("answers an entry at a location the desk can't manage like an unknown one (QM-130)", async () => {
    vi.mocked(verifyLocationStaffAccess).mockResolvedValueOnce({
      ok: false,
      response: new Response(null, { status: 404 }),
    } as never);
    const res = await patch({ status: "IN_PROGRESS" });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: { code: "ENTRY_NOT_FOUND", message: "Queue entry not found" } });
    expect(verifyLocationStaffAccess).toHaveBeenCalledWith(db, expect.objectContaining({ sub: "op_1" }), "loc_1");
    expect(moveEntry).not.toHaveBeenCalled();
  });

  it("passes the requested move, the location and the desk's id to the lifecycle", async () => {
    await patch({ status: "CANCELLED", reason: "Entered twice", expectedStatus: "NO_SHOW" });
    expect(moveEntry).toHaveBeenCalledWith(
      db,
      EXISTING,
      LOCATION,
      { status: "CANCELLED", reason: "Entered twice", expectedStatus: "NO_SHOW" },
      "op_1",
    );

    await patch({ status: "WAITING", placement: "end" });
    expect(vi.mocked(moveEntry).mock.calls[1]![3]).toEqual({ status: "WAITING", placement: "end" });

    await patch({ status: "COMPLETED", notes: "Rx issued" });
    expect(vi.mocked(moveEntry).mock.calls[2]![3]).toEqual({ status: "COMPLETED", notes: "Rx issued" });
  });

  it("answers with the desk entry for a successful move", async () => {
    const res = await patch({ status: "COMPLETED", notes: "Rx issued" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      entry: {
        id: "qe_1",
        locationId: "loc_1",
        locationName: "Andheri West OPD",
        patientName: "Rohit",
        gender: "MALE",
        age: 34,
        tokenNumber: 7,
        queueDate: "2026-12-04",
        entryType: "ONLINE",
        status: "COMPLETED",
        positionAhead: 0,
        notes: "Rx issued",
        notifiedAt: "2026-12-04T09:00:00.000Z",
        completedAt: "2026-12-04T10:00:00.000Z",
        createdAt: "2026-12-04T08:00:00.000Z",
      },
    });
  });

  it("answers null times as null", async () => {
    vi.mocked(moveEntry).mockResolvedValueOnce({
      ok: true,
      entry: { ...MOVED, status: "WAITING", notes: null, notifiedAt: null, completedAt: null },
    } as never);
    const { entry } = await (await patch({ status: "WAITING" })).json();
    expect(entry).toMatchObject({ notifiedAt: null, completedAt: null, notes: null });
  });

  it.each([
    ["STATUS_CHANGED", "This entry was changed at another desk"],
    ["INVALID_TRANSITION", "Cannot transition queue entry from WAITING to COMPLETED"],
    ["NOT_TODAY", "Only today's queue can be changed back"],
    ["ALREADY_IN_QUEUE", "This visitor already has another active ticket here today"],
  ])("answers the lifecycle's refusal %s with its status, code and message", async (code, message) => {
    vi.mocked(moveEntry).mockResolvedValueOnce({ ok: false, status: 409, code, message });
    const res = await patch({ status: "WAITING" });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: { code, message } });
  });

  it("only accepts a removal reason when removing", async () => {
    const res = await patch({ status: "IN_PROGRESS", reason: "nope" });
    expect(res.status).toBe(400);
    expect(findEntryToMove).not.toHaveBeenCalled();
  });

  it("refuses a status the desk can't set before reading the entry", async () => {
    const res = await patch({ status: "EXPIRED" });
    expect(res.status).toBe(400);
    expect(findEntryToMove).not.toHaveBeenCalled();
  });
});
