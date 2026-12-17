import { beforeEach, describe, expect, it, vi } from "vitest";
import { signAccessToken } from "@/lib/auth/jwt";
import * as prismaModule from "@/lib/prisma";
import * as lifecycleModule from "@/lib/queue/lifecycle";
import { resetRateLimiterForTests } from "@/lib/rate-limit";
import { PATCH as statusPatch } from "./[id]/status/route";
import { POST as callNextPost } from "./call-next/route";

// QM-188: calling and moving entries (locks, claim, audit, events) is the lifecycle module's,
// tested against Postgres in lib/queue/lifecycle.db.test.ts. These tests stub it and check the
// routes' auth, access and mapping to HTTP.

const LOCATION = {
  id: "loc_1",
  organizationId: "org_1",
  name: "OPD Counter 1",
  timezone: "Asia/Kolkata",
  deletedAt: null,
};

const EXISTING = {
  id: "qe_1",
  locationId: "loc_1",
  status: "IN_PROGRESS",
  notes: null,
  completedAt: null,
} as unknown as lifecycleModule.MovableEntry;

function ownerDb() {
  const prisma = {
    serviceLocation: { findFirst: vi.fn().mockResolvedValue(LOCATION) },
  } as unknown as ReturnType<typeof prismaModule.getPrisma>;
  vi.spyOn(prismaModule, "getPrisma").mockReturnValue(prisma);
  return prisma;
}

async function ownerToken() {
  const { token } = await signAccessToken({
    sub: "sp_1",
    email: "owner@clinic.example",
    role: "SERVICE_PROVIDER",
    organizationId: "org_1",
  });
  return token;
}

const patchRequest = (token: string, body: unknown) =>
  new Request("http://localhost/api/v1/queue/qe_1/status", {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
const callNextRequest = (token: string) =>
  new Request("http://localhost/api/v1/queue/call-next", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ locationId: "loc_1" }),
  });
const params = { params: Promise.resolve({ id: "qe_1" }) };

describe("SERVICE_PROVIDER / OPERATOR desk & fallback routes", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    resetRateLimiterForTests();
  });

  it("blocks USER role from PATCH /status and POST /call-next", async () => {
    const { token } = await signAccessToken({
      sub: "u_1",
      email: "user@example.com",
      role: "USER",
    });

    const statusRes = await statusPatch(
      new Request("http://localhost/api/v1/queue/qe_1/status", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ status: "IN_PROGRESS" }),
      }),
      { params: Promise.resolve({ id: "qe_1" }) },
    );
    expect(statusRes.status).toBe(403);

    const callNextRes = await callNextPost(
      new Request("http://localhost/api/v1/queue/call-next", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ locationId: "loc_1" }),
      }),
    );
    expect(callNextRes.status).toBe(403);
  });

  it("blocks cross-org SERVICE_PROVIDER IDOR on PATCH /status", async () => {
    const { token } = await signAccessToken({
      sub: "sp_other",
      email: "other@clinic.example",
      role: "SERVICE_PROVIDER",
      organizationId: "org_other",
    });

    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
      queueEntry: {
        findUnique: vi.fn().mockResolvedValue({
          id: "qe_1",
          locationId: "loc_1",
          status: "IN_PROGRESS",
          notes: null,
          completedAt: null,
        }),
      },
      serviceLocation: {
        findFirst: vi.fn().mockResolvedValue({
          id: "loc_1",
          organizationId: "org_1",
          deletedAt: null,
        }),
      },
    } as unknown as ReturnType<typeof prismaModule.getPrisma>);
    const moveEntry = vi.spyOn(lifecycleModule, "moveEntry");

    const res = await statusPatch(
      new Request("http://localhost/api/v1/queue/qe_1/status", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ status: "COMPLETED", notes: "Rx issued" }),
      }),
      { params: Promise.resolve({ id: "qe_1" }) },
    );
    expect(res.status).toBe(404); // QM-130: like an unknown entry
    expect((await res.json()).error.code).toBe("ENTRY_NOT_FOUND");
    expect(moveEntry).not.toHaveBeenCalled();
  });

  it("blocks cross-org SERVICE_PROVIDER and unassigned OPERATOR on POST /call-next", async () => {
    const { token: otherSpToken } = await signAccessToken({
      sub: "sp_other",
      email: "other@clinic.example",
      role: "SERVICE_PROVIDER",
      organizationId: "org_other",
    });

    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
      serviceLocation: {
        findFirst: vi.fn().mockResolvedValue({
          id: "loc_1",
          organizationId: "org_1",
          deletedAt: null,
        }),
      },
      locationOperator: {
        findFirst: vi.fn().mockResolvedValue(null),
      },
    } as unknown as ReturnType<typeof prismaModule.getPrisma>);

    const idorRes = await callNextPost(
      new Request("http://localhost/api/v1/queue/call-next", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${otherSpToken}`,
        },
        body: JSON.stringify({ locationId: "loc_1" }),
      }),
    );
    expect(idorRes.status).toBe(404); // QM-130: like an unknown location

    const { token: unassignedOpToken } = await signAccessToken({
      sub: "op_other",
      email: "opother@clinic.example",
      role: "OPERATOR",
    });
    const opRes = await callNextPost(
      new Request("http://localhost/api/v1/queue/call-next", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${unassignedOpToken}`,
        },
        body: JSON.stringify({ locationId: "loc_1" }),
      }),
    );
    expect(opRes.status).toBe(404);
  });


  it("answers the lifecycle's refused move (WAITING -> COMPLETED) with 409 and its code", async () => {
    const prisma = ownerDb();
    vi.spyOn(lifecycleModule, "findEntryToMove").mockResolvedValue({ ...EXISTING, status: "WAITING" });
    const move = vi.spyOn(lifecycleModule, "moveEntry").mockResolvedValue({
      ok: false,
      status: 409,
      code: "INVALID_TRANSITION",
      message: "Cannot transition queue entry from WAITING to COMPLETED",
    });

    const res = await statusPatch(patchRequest(await ownerToken(), { status: "COMPLETED" }), params);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: { code: "INVALID_TRANSITION", message: "Cannot transition queue entry from WAITING to COMPLETED" },
    });
    expect(move).toHaveBeenCalledWith(
      prisma,
      { ...EXISTING, status: "WAITING" },
      expect.objectContaining({ id: "loc_1", timezone: "Asia/Kolkata" }),
      { status: "COMPLETED" },
      "sp_1",
    );
  });

  it("completes IN_PROGRESS entry with notes and completedAt, and no PII in the response", async () => {
    const prisma = ownerDb();
    vi.spyOn(lifecycleModule, "findEntryToMove").mockResolvedValue(EXISTING);
    const move = vi.spyOn(lifecycleModule, "moveEntry").mockResolvedValue({
      ok: true,
      entry: {
        id: "qe_1",
        locationId: "loc_1",
        patientName: "Rohit",
        gender: "MALE",
        age: 32,
        tokenNumber: 1,
        queueDate: new Date("2026-12-04T00:00:00.000Z"),
        entryType: "ONLINE",
        status: "COMPLETED",
        notes: "Prescribed rest",
        notifiedAt: null,
        completedAt: new Date("2026-12-04T12:30:00.000Z"),
        createdAt: new Date("2026-12-04T11:00:00.000Z"),
      },
    } as never);

    const res = await statusPatch(
      patchRequest(await ownerToken(), { status: "COMPLETED", notes: "Prescribed rest" }),
      params,
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    // QM-189: the exact JSON, key order included, so the shared entry mapper changes nothing.
    expect(JSON.stringify(body.entry)).toMatchInlineSnapshot(`"{"id":"qe_1","locationId":"loc_1","locationName":"OPD Counter 1","patientName":"Rohit","gender":"MALE","age":32,"tokenNumber":1,"queueDate":"2026-12-04","entryType":"ONLINE","status":"COMPLETED","positionAhead":0,"notes":"Prescribed rest","notifiedAt":null,"completedAt":"2026-12-04T12:30:00.000Z","createdAt":"2026-12-04T11:00:00.000Z"}"`);
    expect(body.entry).toEqual({
      id: "qe_1",
      locationId: "loc_1",
      locationName: "OPD Counter 1",
      patientName: "Rohit",
      gender: "MALE",
      age: 32,
      tokenNumber: 1,
      queueDate: "2026-12-04",
      entryType: "ONLINE",
      status: "COMPLETED",
      positionAhead: 0,
      notes: "Prescribed rest",
      notifiedAt: null,
      completedAt: "2026-12-04T12:30:00.000Z",
      createdAt: "2026-12-04T11:00:00.000Z",
    });
    expect(body.entry.phoneNumber).toBeUndefined();
    expect(move).toHaveBeenCalledWith(
      prisma,
      EXISTING,
      expect.objectContaining({ id: "loc_1" }),
      { status: "COMPLETED", notes: "Prescribed rest" },
      "sp_1",
    );
  });

  it("calls next waiting entry via POST /api/v1/queue/call-next for the desk's location", async () => {
    const prisma = ownerDb();
    const call = vi.spyOn(lifecycleModule, "callNext").mockResolvedValue({
      ok: true,
      entry: {
        id: "qe_2",
        locationId: "loc_1",
        patientName: "Meera",
        gender: "FEMALE",
        age: 29,
        tokenNumber: 2,
        queueDate: new Date("2026-12-04T00:00:00.000Z"),
        entryType: "WALK_IN",
        status: "IN_PROGRESS",
        notes: null,
        notifiedAt: new Date("2026-12-04T12:00:00.000Z"),
        completedAt: null,
        createdAt: new Date("2026-12-04T12:10:00.000Z"),
      },
    } as never);

    const res = await callNextPost(callNextRequest(await ownerToken()));
    expect(res.status).toBe(200);
    const { entry } = await res.json();
    // QM-189: the exact JSON, key order included, so the shared entry mapper changes nothing.
    expect(JSON.stringify(entry)).toMatchInlineSnapshot(`"{"id":"qe_2","locationId":"loc_1","locationName":"OPD Counter 1","patientName":"Meera","gender":"FEMALE","age":29,"tokenNumber":2,"queueDate":"2026-12-04","entryType":"WALK_IN","status":"IN_PROGRESS","positionAhead":0,"notes":null,"notifiedAt":"2026-12-04T12:00:00.000Z","completedAt":null,"createdAt":"2026-12-04T12:10:00.000Z"}"`);
    expect(entry).toEqual({
      id: "qe_2",
      locationId: "loc_1",
      locationName: "OPD Counter 1",
      patientName: "Meera",
      gender: "FEMALE",
      age: 29,
      tokenNumber: 2,
      queueDate: "2026-12-04",
      entryType: "WALK_IN",
      status: "IN_PROGRESS",
      positionAhead: 0,
      notes: null,
      notifiedAt: "2026-12-04T12:00:00.000Z",
      completedAt: null,
      createdAt: "2026-12-04T12:10:00.000Z",
    });
    expect(call).toHaveBeenCalledWith(prisma, expect.objectContaining({ id: "loc_1", timezone: "Asia/Kolkata" }), "sp_1");
  });

  it("returns 404 NO_WAITING_ENTRIES when queue has no waiting tokens", async () => {
    const { token } = await signAccessToken({
      sub: "op_1",
      email: "op@clinic.example",
      role: "OPERATOR",
    });

    const prisma = {
      serviceLocation: { findFirst: vi.fn().mockResolvedValue(LOCATION) },
      locationOperator: {
        findFirst: vi.fn().mockResolvedValue({ id: "assign_1", isActive: true, location: LOCATION }),
      },
    } as unknown as ReturnType<typeof prismaModule.getPrisma>;
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue(prisma);
    const call = vi.spyOn(lifecycleModule, "callNext").mockResolvedValue({
      ok: false,
      status: 404,
      code: "NO_WAITING_ENTRIES",
      message: "No waiting tokens in queue",
    });

    const res = await callNextPost(callNextRequest(token));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: { code: "NO_WAITING_ENTRIES", message: "No waiting tokens in queue" } });
    expect(call).toHaveBeenCalledWith(prisma, expect.objectContaining({ id: "loc_1" }), "op_1");
  });

  it("returns 409 when another desk won the claim in PATCH /status and POST /call-next", async () => {
    ownerDb();
    vi.spyOn(lifecycleModule, "findEntryToMove").mockResolvedValue({ ...EXISTING, status: "WAITING" });
    vi.spyOn(lifecycleModule, "moveEntry").mockResolvedValue({
      ok: false,
      status: 409,
      code: "STATUS_CHANGED",
      message: "This entry was changed at another desk",
    });
    vi.spyOn(lifecycleModule, "callNext").mockResolvedValue({
      ok: false,
      status: 409,
      code: "INVALID_TRANSITION",
      message: "Next token was claimed concurrently",
    });
    const token = await ownerToken();

    const statusConflict = await statusPatch(patchRequest(token, { status: "IN_PROGRESS" }), params);
    expect(statusConflict.status).toBe(409);
    expect((await statusConflict.json()).error.code).toBe("STATUS_CHANGED");

    const callNextConflict = await callNextPost(callNextRequest(token));
    expect(callNextConflict.status).toBe(409);
    expect(await callNextConflict.json()).toEqual({
      error: { code: "INVALID_TRANSITION", message: "Next token was claimed concurrently" },
    });
  });
});
