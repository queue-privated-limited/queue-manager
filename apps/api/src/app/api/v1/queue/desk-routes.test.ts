import { beforeEach, describe, expect, it, vi } from "vitest";
import { signAccessToken } from "@/lib/auth/jwt";
import * as prismaModule from "@/lib/prisma";
import { resetRateLimiterForTests } from "@/lib/rate-limit";
import { PATCH as statusPatch } from "./[id]/status/route";
import { POST as callNextPost } from "./call-next/route";
import { expireStaleEntries } from "@/lib/queue/expire";

// Day-close expiry (QM-62) has its own tests (lib/queue/expire.test.ts); stub it here.
vi.mock("@/lib/queue/expire", () => ({
  expireStaleEntries: vi.fn(async () => ({ expired: 0 })),
  expireLocationEntries: vi.fn(async () => ({ expired: 0 })),
}));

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
  });

  it("rejects invalid state transition (WAITING -> COMPLETED) with 409", async () => {
    const { token } = await signAccessToken({
      sub: "sp_1",
      email: "owner@clinic.example",
      role: "SERVICE_PROVIDER",
      organizationId: "org_1",
    });

    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
      queueEntry: {
        findUnique: vi.fn().mockResolvedValue({
          id: "qe_1",
          locationId: "loc_1",
          status: "WAITING",
          notes: null,
          completedAt: null,
        }),
      },
      serviceLocation: {
        findFirst: vi.fn().mockResolvedValue({
          id: "loc_1",
          organizationId: "org_1",
          name: "OPD Counter 1",
          deletedAt: null,
        }),
      },
    } as unknown as ReturnType<typeof prismaModule.getPrisma>);

    const res = await statusPatch(
      new Request("http://localhost/api/v1/queue/qe_1/status", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ status: "COMPLETED" }),
      }),
      { params: Promise.resolve({ id: "qe_1" }) },
    );
    expect(res.status).toBe(409);
  });

  it("completes IN_PROGRESS entry with notes, completedAt, AuditLog, and no PII", async () => {
    const { token } = await signAccessToken({
      sub: "sp_1",
      email: "owner@clinic.example",
      role: "SERVICE_PROVIDER",
      organizationId: "org_1",
    });

    const completedAt = new Date("2026-12-04T12:30:00.000Z");
    const auditCreate = vi.fn().mockResolvedValue({ id: "aud_1" });
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const findUnique = vi
      .fn()
      .mockResolvedValueOnce({
        id: "qe_1",
        locationId: "loc_1",
        status: "IN_PROGRESS",
        notes: null,
        completedAt: null,
      })
      .mockResolvedValueOnce({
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
        completedAt,
        createdAt: new Date("2026-12-04T11:00:00.000Z"),
      });

    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
      queueEntry: { findUnique },
      serviceLocation: {
        findFirst: vi.fn().mockResolvedValue({
          id: "loc_1",
          organizationId: "org_1",
          name: "OPD Counter 1",
          deletedAt: null,
        }),
      },
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          queueEntry: { updateMany, findUnique },
          auditLog: { create: auditCreate },
        }),
      ),
    } as unknown as ReturnType<typeof prismaModule.getPrisma>);

    const res = await statusPatch(
      new Request("http://localhost/api/v1/queue/qe_1/status", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ status: "COMPLETED", notes: "Prescribed rest" }),
      }),
      { params: Promise.resolve({ id: "qe_1" }) },
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    // QM-189: the exact JSON, key order included, so the shared entry mapper changes nothing.
    expect(JSON.stringify(body.entry)).toMatchInlineSnapshot(`"{"id":"qe_1","locationId":"loc_1","locationName":"OPD Counter 1","patientName":"Rohit","gender":"MALE","age":32,"tokenNumber":1,"queueDate":"2026-12-04","entryType":"ONLINE","status":"COMPLETED","positionAhead":0,"notes":"Prescribed rest","notifiedAt":null,"completedAt":"2026-12-04T12:30:00.000Z","createdAt":"2026-12-04T11:00:00.000Z"}"`);
    expect(body.entry).toMatchObject({
      status: "COMPLETED",
      notes: "Prescribed rest",
      completedAt: "2026-12-04T12:30:00.000Z",
    });
    expect(body.entry.phoneNumber).toBeUndefined();
    expect(auditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorId: "sp_1",
        action: "QUEUE_STATUS_UPDATED",
        entityId: "qe_1",
      }),
    });
  });

  it("calls next waiting entry atomically via POST /api/v1/queue/call-next", async () => {
    const { token } = await signAccessToken({
      sub: "sp_1",
      email: "owner@clinic.example",
      role: "SERVICE_PROVIDER",
      organizationId: "org_1",
    });

    const auditCreate = vi.fn().mockResolvedValue({ id: "aud_2" });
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
          queueDate: new Date("2026-12-04T00:00:00.000Z"),
          entryType: "WALK_IN",
          status: "IN_PROGRESS",
          notes: null,
          notifiedAt: null,
          completedAt: null,
          createdAt: new Date("2026-12-04T12:10:00.000Z"),
        }),
      },
      auditLog: { create: auditCreate },
    };

    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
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
    } as unknown as ReturnType<typeof prismaModule.getPrisma>);

    const res = await callNextPost(
      new Request("http://localhost/api/v1/queue/call-next", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ locationId: "loc_1" }),
      }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    // QM-189: the exact JSON, key order included, so the shared entry mapper changes nothing.
    expect(JSON.stringify(body.entry)).toMatchInlineSnapshot(`"{"id":"qe_2","locationId":"loc_1","locationName":"OPD Counter 1","patientName":"Meera","gender":"FEMALE","age":29,"tokenNumber":2,"queueDate":"2026-12-04","entryType":"WALK_IN","status":"IN_PROGRESS","positionAhead":0,"notes":null,"notifiedAt":null,"completedAt":null,"createdAt":"2026-12-04T12:10:00.000Z"}"`);
    expect(body.entry).toMatchObject({
      id: "qe_2",
      tokenNumber: 2,
      status: "IN_PROGRESS",
    });
    expect(auditCreate).toHaveBeenCalledTimes(1);
    // QM-62: call-next closes out earlier queue days first.
    expect(expireStaleEntries).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: "loc_1" }));
  });

  it("returns 404 NO_WAITING_ENTRIES when queue has no waiting tokens", async () => {
    const { token } = await signAccessToken({
      sub: "op_1",
      email: "op@clinic.example",
      role: "OPERATOR",
    });

    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
      serviceLocation: {
        findFirst: vi.fn().mockResolvedValue({
          id: "loc_1",
          organizationId: "org_1",
          name: "OPD Counter 1",
          timezone: "Asia/Kolkata",
          deletedAt: null,
        }),
      },
      locationOperator: {
        findFirst: vi.fn().mockResolvedValue({
          id: "assign_1",
          isActive: true,
          location: { id: "loc_1", organizationId: "org_1", name: "OPD Counter 1", timezone: "Asia/Kolkata", deletedAt: null },
        }),
      },
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $queryRaw: vi.fn().mockResolvedValue([{ id: "loc_1" }]),
          queueEntry: { findFirst: vi.fn().mockResolvedValue(null) },
        }),
      ),
    } as unknown as ReturnType<typeof prismaModule.getPrisma>);

    const res = await callNextPost(
      new Request("http://localhost/api/v1/queue/call-next", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ locationId: "loc_1" }),
      }),
    );
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error.code).toBe("NO_WAITING_ENTRIES");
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

  it("returns 409 on concurrent updateMany conflict in PATCH /status and POST /call-next", async () => {
    const { token } = await signAccessToken({
      sub: "sp_1",
      email: "owner@clinic.example",
      role: "SERVICE_PROVIDER",
      organizationId: "org_1",
    });

    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
      queueEntry: {
        findUnique: vi.fn().mockResolvedValue({
          id: "qe_1",
          locationId: "loc_1",
          status: "WAITING",
          notes: null,
          completedAt: null,
        }),
      },
      serviceLocation: {
        findFirst: vi.fn().mockResolvedValue({
          id: "loc_1",
          organizationId: "org_1",
          name: "OPD Counter 1",
          timezone: "Asia/Kolkata",
          deletedAt: null,
        }),
      },
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $queryRaw: vi.fn().mockResolvedValue([{ id: "loc_1" }]),
          queueEntry: {
            findFirst: vi.fn().mockResolvedValue({ id: "qe_1", status: "WAITING" }),
            updateMany: vi.fn().mockResolvedValue({ count: 0 }),
          },
        }),
      ),
    } as unknown as ReturnType<typeof prismaModule.getPrisma>);

    const statusConflict = await statusPatch(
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
    expect(statusConflict.status).toBe(409);

    const callNextConflict = await callNextPost(
      new Request("http://localhost/api/v1/queue/call-next", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ locationId: "loc_1" }),
      }),
    );
    expect(callNextConflict.status).toBe(409);
  });

  it("supports NO_SHOW transition and ignores notes when status is not COMPLETED", async () => {
    const { token } = await signAccessToken({
      sub: "sp_1",
      email: "owner@clinic.example",
      role: "SERVICE_PROVIDER",
      organizationId: "org_1",
    });

    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const auditCreate = vi.fn().mockResolvedValue({ id: "aud_3" });
    const findUnique = vi
      .fn()
      .mockResolvedValueOnce({
        id: "qe_1",
        locationId: "loc_1",
        status: "WAITING",
        notes: null,
        completedAt: null,
      })
      .mockResolvedValueOnce({
        id: "qe_1",
        locationId: "loc_1",
        patientName: "Rohit",
        gender: null,
        age: null,
        tokenNumber: 1,
        queueDate: new Date("2026-12-04T00:00:00.000Z"),
        entryType: "ONLINE",
        status: "NO_SHOW",
        notes: null,
        notifiedAt: null,
        completedAt: null,
        createdAt: new Date("2026-12-04T11:00:00.000Z"),
      });

    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
      queueEntry: { findUnique },
      serviceLocation: {
        findFirst: vi.fn().mockResolvedValue({
          id: "loc_1",
          organizationId: "org_1",
          name: "OPD Counter 1",
          deletedAt: null,
        }),
      },
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          queueEntry: { updateMany, findUnique },
          auditLog: { create: auditCreate },
        }),
      ),
    } as unknown as ReturnType<typeof prismaModule.getPrisma>);

    const res = await statusPatch(
      new Request("http://localhost/api/v1/queue/qe_1/status", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ status: "NO_SHOW", notes: "Should be ignored" }),
      }),
      { params: Promise.resolve({ id: "qe_1" }) },
    );
    expect(res.status).toBe(200);
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: "qe_1", status: "WAITING" },
      data: {
        status: "NO_SHOW",
        notes: null,
        completedAt: null,
      },
    });
  });
});
