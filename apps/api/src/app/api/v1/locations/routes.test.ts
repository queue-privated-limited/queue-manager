import { beforeEach, describe, expect, it, vi } from "vitest";
import { signAccessToken } from "@/lib/auth/jwt";
import * as prismaModule from "@/lib/prisma";
import { GET as listLocations, POST as createLocation } from "./route";
import {
  DELETE as deleteLocation,
  GET as getLocationById,
  PATCH as updateLocation,
} from "./[id]/route";
import { expireLocationEntries } from "@/lib/queue/expire";
import { getLocationQueueDate } from "@/lib/queue/date";

// Day-close expiry (QM-62) has its own tests (lib/queue/expire.test.ts); stub it here.
vi.mock("@/lib/queue/expire", () => ({
  expireStaleEntries: vi.fn(async () => ({ expired: 0 })),
  expireLocationEntries: vi.fn(async () => ({ expired: 0 })),
}));

describe("ServiceLocation CRUD & RBAC routes", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("lists active locations and coerces float/empty limit to integer", async () => {
    const findMany = vi.fn().mockResolvedValue([
      {
        id: "loc_1",
        organizationId: "org_1",
        name: "Andheri West OPD",
        address: "Mumbai",
        timezone: "Asia/Kolkata",
        isQueueOpen: true,
        closedOn: null,
        notifyThreshold: 2,
        createdAt: new Date(),
      },
    ]);
    const mockPrisma = { serviceLocation: { findMany } };
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue(
      mockPrisma as unknown as ReturnType<typeof prismaModule.getPrisma>,
    );

    const res = await listLocations(
      new Request("http://localhost/api/v1/locations?openOnly=true&limit=10.7"),
    );
    expect(res.status).toBe(200);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({ take: 10 }),
    );
  });

  // QM-67: a location closed with Close day is hidden from visitors until its next queue day.
  it("openOnly leaves out locations closed for today and reports closedForToday", async () => {
    const row = {
      organizationId: "org_1",
      address: null,
      timezone: "Asia/Kolkata",
      isQueueOpen: true,
      closedOn: null,
      notifyThreshold: 2,
      createdAt: new Date(),
    };
    const today = getLocationQueueDate("Asia/Kolkata");
    const yesterday = new Date(today.getTime() - 24 * 60 * 60 * 1000);
    const findMany = vi.fn().mockResolvedValue([
      { ...row, id: "loc_closed_today", name: "Closed today", closedOn: today },
      { ...row, id: "loc_closed_yesterday", name: "Closed yesterday", closedOn: yesterday },
      { ...row, id: "loc_open", name: "Open", closedOn: null },
    ]);
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
      serviceLocation: { findMany },
    } as unknown as ReturnType<typeof prismaModule.getPrisma>);

    const open = await listLocations(new Request("http://localhost/api/v1/locations?openOnly=true"));
    const openBody = (await open.json()) as { locations: Array<{ id: string; closedForToday: boolean }> };
    expect(openBody.locations.map((l) => l.id)).toEqual(["loc_closed_yesterday", "loc_open"]);
    expect(openBody.locations.every((l) => l.closedForToday === false)).toBe(true);

    const all = await listLocations(new Request("http://localhost/api/v1/locations"));
    const allBody = (await all.json()) as { locations: Array<{ id: string; closedForToday: boolean }> };
    expect(allBody.locations.map((l) => l.closedForToday)).toEqual([true, false, false]);
    expect(allBody.locations[0]).not.toHaveProperty("closedOn");
  });

  it("enforces auth and tenant scoping for GET /api/v1/locations?mine=true", async () => {
    const unauth = await listLocations(
      new Request("http://localhost/api/v1/locations?mine=true"),
    );
    expect(unauth.status).toBe(401);

    const { token } = await signAccessToken({
      sub: "sp_1",
      email: "dr@rohikar.example",
      role: "SERVICE_PROVIDER",
      organizationId: "org_1",
    });

    const findMany = vi.fn().mockResolvedValue([]);
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
      serviceLocation: { findMany },
    } as unknown as ReturnType<typeof prismaModule.getPrisma>);

    const res = await listLocations(
      new Request(
        "http://localhost/api/v1/locations?mine=true&organizationId=org_other",
        { headers: { Authorization: `Bearer ${token}` } },
      ),
    );
    expect(res.status).toBe(200);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ organizationId: "org_1" }),
      }),
    );
  });

  it("returns 200 or 404 on GET /api/v1/locations/[id]", async () => {
    const findFirst = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({
      id: "loc_1",
      organizationId: "org_1",
      name: "Clinic",
      address: null,
      timezone: "Asia/Kolkata",
      isQueueOpen: true,
      closedOn: null,
      notifyThreshold: 2,
      createdAt: new Date(),
    });
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
      serviceLocation: { findFirst },
    } as unknown as ReturnType<typeof prismaModule.getPrisma>);

    const notFound = await getLocationById(
      new Request("http://localhost/api/v1/locations/missing"),
      { params: Promise.resolve({ id: "missing" }) },
    );
    expect(notFound.status).toBe(404);

    const found = await getLocationById(
      new Request("http://localhost/api/v1/locations/loc_1"),
      { params: Promise.resolve({ id: "loc_1" }) },
    );
    expect(found.status).toBe(200);
  });

  it("rejects POST /api/v1/locations for USER and OPERATOR roles", async () => {
    for (const role of ["USER", "OPERATOR"] as const) {
      const { token } = await signAccessToken({
        sub: "u_1",
        email: "user@example.com",
        role,
      });

      const res = await createLocation(
        new Request("http://localhost/api/v1/locations", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ name: "Clinic" }),
        }),
      );
      expect(res.status).toBe(403);
    }
  });

  it("creates ServiceLocation and AuditLog for SERVICE_PROVIDER", async () => {
    const { token } = await signAccessToken({
      sub: "sp_1",
      email: "dr@rohikar.example",
      role: "SERVICE_PROVIDER",
      organizationId: "org_1",
    });

    const auditCreate = vi.fn().mockResolvedValue({ id: "aud_1" });
    const locCreate = vi.fn().mockResolvedValue({
      id: "loc_new",
      organizationId: "org_1",
      name: "Bandra Clinic",
      address: "Mumbai",
      timezone: "Asia/Kolkata",
      isQueueOpen: true,
      closedOn: null,
      notifyThreshold: 2,
      createdAt: new Date(),
    });

    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          serviceLocation: { create: locCreate },
          auditLog: { create: auditCreate },
        }),
      ),
    } as unknown as ReturnType<typeof prismaModule.getPrisma>);

    const res = await createLocation(
      new Request("http://localhost/api/v1/locations", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ name: "Bandra Clinic", address: "Mumbai" }),
      }),
    );

    expect(res.status).toBe(201);
    expect(auditCreate).toHaveBeenCalledTimes(1);
  });

  it("updates and soft-deletes own ServiceLocation with AuditLog", async () => {
    const { token } = await signAccessToken({
      sub: "sp_1",
      email: "dr@rohikar.example",
      role: "SERVICE_PROVIDER",
      organizationId: "org_1",
    });

    const auditCreate = vi.fn().mockResolvedValue({ id: "aud_2" });
    const locUpdate = vi.fn().mockResolvedValue({
      id: "loc_1",
      organizationId: "org_1",
      name: "Bandra Clinic",
      address: "Mumbai",
      timezone: "Asia/Kolkata",
      isQueueOpen: false,
      closedOn: null,
      notifyThreshold: 2,
      createdAt: new Date(),
    });

    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
      serviceLocation: {
        findFirst: vi.fn().mockResolvedValue({
          id: "loc_1",
          organizationId: "org_1",
          deletedAt: null,
        }),
        update: locUpdate,
      },
      auditLog: { create: auditCreate },
      $transaction: vi.fn(async (arg: unknown) => {
        if (typeof arg === "function") {
          return (arg as (tx: unknown) => Promise<unknown>)({
            serviceLocation: { update: locUpdate },
            auditLog: { create: auditCreate },
          });
        }
        return Promise.all(arg as Promise<unknown>[]);
      }),
    } as unknown as ReturnType<typeof prismaModule.getPrisma>);

    const patchRes = await updateLocation(
      new Request("http://localhost/api/v1/locations/loc_1", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ isQueueOpen: false }),
      }),
      { params: Promise.resolve({ id: "loc_1" }) },
    );
    expect(patchRes.status).toBe(200);

    const delRes = await deleteLocation(
      new Request("http://localhost/api/v1/locations/loc_1", {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      }),
      { params: Promise.resolve({ id: "loc_1" }) },
    );
    expect(delRes.status).toBe(200);
    expect(auditCreate).toHaveBeenCalledTimes(2);
    // QM-62: deleting a location expires its tickets inside the delete transaction (the tx client).
    const [txArg, locArg] = vi.mocked(expireLocationEntries).mock.calls[0]!;
    expect(locArg).toBe("loc_1");
    expect(txArg).not.toHaveProperty("$transaction");
  });

  it("blocks cross-tenant PATCH and DELETE on ServiceLocation", async () => {
    const { token } = await signAccessToken({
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
    } as unknown as ReturnType<typeof prismaModule.getPrisma>);

    const patchRes = await updateLocation(
      new Request("http://localhost/api/v1/locations/loc_1", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ isQueueOpen: false }),
      }),
      { params: Promise.resolve({ id: "loc_1" }) },
    );
    expect(patchRes.status).toBe(403);

    const delRes = await deleteLocation(
      new Request("http://localhost/api/v1/locations/loc_1", {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      }),
      { params: Promise.resolve({ id: "loc_1" }) },
    );
    expect(delRes.status).toBe(403);
  });
});
