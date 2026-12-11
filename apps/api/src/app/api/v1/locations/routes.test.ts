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
import { resetRateLimiterForTests } from "@/lib/rate-limit";

// Day-close expiry (QM-62) has its own tests (lib/queue/expire.test.ts); stub it here.
vi.mock("@/lib/queue/expire", () => ({
  expireStaleEntries: vi.fn(async () => ({ expired: 0 })),
  expireLocationEntries: vi.fn(async () => ({ expired: 0 })),
}));

describe("ServiceLocation CRUD & RBAC routes", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    resetRateLimiterForTests();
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
      new Request("http://localhost/api/v1/locations?limit=10.7"),
    );
    expect(res.status).toBe(200);
    // One row more than the page, to learn whether another page exists (QM-86).
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({ take: 11, orderBy: [{ name: "asc" }, { id: "asc" }] }),
    );
    const body = (await res.json()) as { locations: unknown[]; hasMore: boolean; nextCursor: string | null };
    expect(body.locations).toHaveLength(1);
    expect(body).toMatchObject({ hasMore: false, nextCursor: null });
  });

  // QM-67 and QM-86: the open filter is part of the query, so it is applied before the limit.
  // What the filter lets through is covered in lib/locations/list.test.ts.
  it("openOnly asks the database for open, not-closed-today rows only", async () => {
    const today = getLocationQueueDate("Asia/Kolkata");
    const findMany = vi
      .fn()
      .mockResolvedValueOnce([{ timezone: "Asia/Kolkata" }])
      .mockResolvedValueOnce([]);
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
      serviceLocation: { findMany },
    } as unknown as ReturnType<typeof prismaModule.getPrisma>);

    const res = await listLocations(new Request("http://localhost/api/v1/locations?openOnly=true"));
    expect(res.status).toBe(200);
    const where = findMany.mock.calls[1]![0].where;
    expect(where).toMatchObject({ deletedAt: null, isQueueOpen: true });
    expect(where.AND).toEqual([
      {
        OR: [
          { closedOn: null },
          { closedOn: { lt: expect.any(Date) } },
          { timezone: "Asia/Kolkata", closedOn: { lt: today } },
        ],
      },
    ]);
  });

  it("passes the search words and the cursor to the query, and returns the next cursor", async () => {
    const row = {
      organizationId: "org_1",
      address: "Aarey Road",
      timezone: "Asia/Kolkata",
      isQueueOpen: true,
      closedOn: null,
      notifyThreshold: 2,
      createdAt: new Date(),
    };
    const findMany = vi.fn().mockResolvedValue([
      { ...row, id: "loc_1", name: "Aarey Dental" },
      { ...row, id: "loc_2", name: "Bright Dental" },
      { ...row, id: "loc_3", name: "City Dental" },
    ]);
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
      serviceLocation: { findMany },
    } as unknown as ReturnType<typeof prismaModule.getPrisma>);

    const first = await listLocations(new Request("http://localhost/api/v1/locations?q=Dental%20AAREY&limit=2"));
    const firstBody = (await first.json()) as { locations: Array<{ id: string }>; hasMore: boolean; nextCursor: string };
    expect(firstBody.locations.map((l) => l.id)).toEqual(["loc_1", "loc_2"]);
    expect(firstBody.hasMore).toBe(true);
    expect(findMany.mock.calls[0]![0].where.AND).toEqual([
      { OR: [{ name: { contains: "Dental", mode: "insensitive" } }, { address: { contains: "Dental", mode: "insensitive" } }] },
      { OR: [{ name: { contains: "AAREY", mode: "insensitive" } }, { address: { contains: "AAREY", mode: "insensitive" } }] },
    ]);

    await listLocations(
      new Request(`http://localhost/api/v1/locations?limit=2&cursor=${encodeURIComponent(firstBody.nextCursor)}`),
    );
    expect(findMany.mock.calls[1]![0].where.AND).toEqual([
      { OR: [{ name: { gt: "Bright Dental" } }, { name: "Bright Dental", id: { gt: "loc_2" } }] },
    ]);
  });

  it("refuses an over-long search and a cursor it did not issue", async () => {
    const findMany = vi.fn();
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
      serviceLocation: { findMany },
    } as unknown as ReturnType<typeof prismaModule.getPrisma>);

    const longSearch = await listLocations(new Request(`http://localhost/api/v1/locations?q=${"a".repeat(81)}`));
    expect(longSearch.status).toBe(400);
    const nul = await listLocations(new Request("http://localhost/api/v1/locations?q=a%00b"));
    expect(nul.status).toBe(400);
    const nineWords = await listLocations(new Request("http://localhost/api/v1/locations?q=a+b+c+d+e+f+g+h+i"));
    expect(nineWords.status).toBe(400);
    const badCursor = await listLocations(new Request("http://localhost/api/v1/locations?cursor=not-a-cursor"));
    expect(badCursor.status).toBe(400);
    expect(((await badCursor.json()) as { error: { code: string } }).error.code).toBe("VALIDATION_ERROR");
    expect(findMany).not.toHaveBeenCalled();
  });

  // QM-86: the list is public, so one address cannot hammer the search.
  it("limits the list to 600 requests a minute per client address", async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
      serviceLocation: { findMany },
    } as unknown as ReturnType<typeof prismaModule.getPrisma>);
    const from = (ip: string) =>
      listLocations(new Request("http://localhost/api/v1/locations?q=dental", { headers: { "cf-connecting-ip": ip } }));

    for (let i = 0; i < 600; i += 1) {
      expect((await from("203.0.113.7")).status).toBe(200);
    }
    const refused = await from("203.0.113.7");
    expect(refused.status).toBe(429);
    expect(((await refused.json()) as { error: { code: string } }).error.code).toBe("RATE_LIMITED");
    expect(findMany).toHaveBeenCalledTimes(600);
    // Another address is not affected.
    expect((await from("203.0.113.8")).status).toBe(200);
  });

  it("enforces auth and tenant scoping for GET /api/v1/locations?mine=true", async () => {
    const unauth = await listLocations(
      new Request("http://localhost/api/v1/locations?mine=true"),
    );
    expect(unauth.status).toBe(401);
    // Auth is checked before the rest of the query is read.
    const unauthBadQuery = await listLocations(
      new Request("http://localhost/api/v1/locations?mine=true&cursor=not-a-cursor"),
    );
    expect(unauthBadQuery.status).toBe(401);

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
    expect(patchRes.status).toBe(404); // QM-130: like an unknown location

    const delRes = await deleteLocation(
      new Request("http://localhost/api/v1/locations/loc_1", {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      }),
      { params: Promise.resolve({ id: "loc_1" }) },
    );
    expect(delRes.status).toBe(404);
  });
});
