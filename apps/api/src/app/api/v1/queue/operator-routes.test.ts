import { beforeEach, describe, expect, it, vi } from "vitest";
import { LiveQueueResponseSchema } from "@qm/shared";
import { signAccessToken } from "@/lib/auth/jwt";
import * as prismaModule from "@/lib/prisma";
import * as lifecycleModule from "@/lib/queue/lifecycle";
import { resetRateLimiterForTests } from "@/lib/rate-limit";
import { GET as liveGet } from "./live/route";
import { GET as locationsGet } from "./locations/route";
import { POST as walkInPost } from "./walk-in/route";
import { expireStaleEntries } from "@/lib/queue/expire";

// Day-close expiry (QM-62) has its own tests (lib/queue/expire.test.ts); stub it here.
vi.mock("@/lib/queue/expire", () => ({
  expireStaleEntries: vi.fn(async () => ({ expired: 0 })),
  expireLocationEntries: vi.fn(async () => ({ expired: 0 })),
}));

describe("OPERATOR / SERVICE_PROVIDER Queue API routes", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    resetRateLimiterForTests();
  });

  it("blocks USER role from /queue/locations, /queue/walk-in, and /queue/live", async () => {
    const { token } = await signAccessToken({
      sub: "u_1",
      email: "user@example.com",
      role: "USER",
    });

    const locRes = await locationsGet(
      new Request("http://localhost/api/v1/queue/locations", {
        headers: { Authorization: `Bearer ${token}` },
      }),
    );
    expect(locRes.status).toBe(403);

    const walkInRes = await walkInPost(
      new Request("http://localhost/api/v1/queue/walk-in", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          locationId: "loc_1",
          patientName: "Walk In",
          phoneNumber: "+919876543210",
        }),
      }),
    );
    expect(walkInRes.status).toBe(403);

    const liveRes = await liveGet(
      new Request("http://localhost/api/v1/queue/live?locationId=loc_1", {
        headers: { Authorization: `Bearer ${token}` },
      }),
    );
    expect(liveRes.status).toBe(403);
  });

  it("returns assigned locations for OPERATOR on GET /api/v1/queue/locations", async () => {
    const { token } = await signAccessToken({
      sub: "op_1",
      email: "op@clinic.example",
      role: "OPERATOR",
    });

    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
      locationOperator: {
        findMany: vi.fn().mockResolvedValue([
          {
            location: {
              id: "loc_1",
              organizationId: "org_1",
              name: "OPD Counter 1",
              address: "Andheri West",
              timezone: "Asia/Kolkata",
              isQueueOpen: true,
              closedOn: null,
              notifyThreshold: 2,
              createdAt: new Date("2026-12-04T09:00:00.000Z"),
            },
          },
        ]),
      },
    } as unknown as ReturnType<typeof prismaModule.getPrisma>);

    const res = await locationsGet(
      new Request("http://localhost/api/v1/queue/locations", {
        headers: { Authorization: `Bearer ${token}` },
      }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.locations).toHaveLength(1);
    expect(body.locations[0].name).toBe("OPD Counter 1");
  });

  it("rejects walk-in intake for unassigned OPERATOR with 404, like an unknown location (QM-130)", async () => {
    const { token } = await signAccessToken({
      sub: "op_unassigned",
      email: "op2@clinic.example",
      role: "OPERATOR",
    });

    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
      serviceLocation: {
        findFirst: vi.fn().mockResolvedValue({
          id: "loc_1",
          organizationId: "org_1",
          name: "OPD Counter 1",
          timezone: "Asia/Kolkata",
          isQueueOpen: true,
          closedOn: null,
          deletedAt: null,
        }),
      },
      locationOperator: {
        findFirst: vi.fn().mockResolvedValue(null),
      },
    } as unknown as ReturnType<typeof prismaModule.getPrisma>);

    const res = await walkInPost(
      new Request("http://localhost/api/v1/queue/walk-in", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          locationId: "loc_1",
          patientName: "Meera",
          gender: "FEMALE",
          age: 29,
          phoneNumber: "+919876543210",
          smsConsent: true,
        }),
      }),
    );
    expect(res.status).toBe(404);
  });

  it("creates WALK_IN entry with gender and age for assigned OPERATOR", async () => {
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
          isQueueOpen: true,
          closedOn: null,
          deletedAt: null,
        }),
      },
      locationOperator: {
        findFirst: vi.fn().mockResolvedValue({
          id: "assign_1",
          isActive: true,
          location: { id: "loc_1", organizationId: "org_1", name: "OPD Counter 1", timezone: "Asia/Kolkata", isQueueOpen: true, closedOn: null, deletedAt: null },
        }),
      },
    } as unknown as ReturnType<typeof prismaModule.getPrisma>);

    vi.spyOn(lifecycleModule, "admitEntry").mockResolvedValueOnce({
      ok: true,
      replayed: false,
      positionAhead: 1,
      entry: {
        id: "qe_walkin",
        locationId: "loc_1",
        locationName: "OPD Counter 1",
        patientName: "Meera",
        gender: "FEMALE",
        age: 29,
        tokenNumber: 2,
        queueDate: new Date("2026-12-04T00:00:00.000Z"),
        entryType: "WALK_IN",
        status: "WAITING",
        smsConsent: true,
        notifiedAt: null,
        createdAt: new Date("2026-12-04T12:10:00.000Z"),
      },
    });

    const res = await walkInPost(
      new Request("http://localhost/api/v1/queue/walk-in", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          locationId: "loc_1",
          patientName: "Meera",
          gender: "FEMALE",
          age: 29,
          phoneNumber: "+919876543210",
          smsConsent: true,
        }),
      }),
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    // QM-189: the exact JSON, key order included, so the shared entry mapper changes nothing.
    expect(JSON.stringify(body.entry)).toMatchInlineSnapshot(`"{"id":"qe_walkin","locationId":"loc_1","locationName":"OPD Counter 1","patientName":"Meera","gender":"FEMALE","age":29,"tokenNumber":2,"queueDate":"2026-12-04","entryType":"WALK_IN","status":"WAITING","positionAhead":1,"smsConsent":true,"notifiedAt":null,"createdAt":"2026-12-04T12:10:00.000Z"}"`);
    expect(body.entry).toMatchObject({
      tokenNumber: 2,
      entryType: "WALK_IN",
      gender: "FEMALE",
      age: 29,
      positionAhead: 1,
    });
    expect(body.entry.phoneNumber).toBeUndefined();
    // QM-212: the consent stored, which is false while SMS isn't configured.
    expect(body.entry.smsConsent).toBe(true);
  });

  it("validates locationId and returns ordered active queue on GET /api/v1/queue/live", async () => {
    const { token } = await signAccessToken({
      sub: "sp_1",
      email: "owner@clinic.example",
      role: "SERVICE_PROVIDER",
      organizationId: "org_1",
    });

    const missing = await liveGet(
      new Request("http://localhost/api/v1/queue/live", {
        headers: { Authorization: `Bearer ${token}` },
      }),
    );
    expect(missing.status).toBe(400);

    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
      serviceLocation: {
        findFirst: vi.fn().mockResolvedValue({
          id: "loc_1",
          organizationId: "org_1",
          name: "OPD Counter 1",
          address: null,
          timezone: "Asia/Kolkata",
          isQueueOpen: true,
          closedOn: null,
          notifyThreshold: 2,
          createdAt: new Date("2026-12-04T09:00:00.000Z"),
          deletedAt: null,
        }),
      },
      queueEntry: {
        findMany: vi.fn().mockResolvedValueOnce([
          {
            id: "qe_1",
            locationId: "loc_1",
            patientName: "Rohit",
            gender: null,
            age: null,
            tokenNumber: 1,
            queueDate: new Date("2026-12-04T00:00:00.000Z"),
            entryType: "ONLINE",
            status: "IN_PROGRESS",
            notifiedAt: null,
            createdAt: new Date("2026-12-04T11:00:00.000Z"),
          },
          {
            id: "qe_2",
            locationId: "loc_1",
            patientName: "Meera",
            gender: "FEMALE",
            age: 29,
            tokenNumber: 2,
            queueDate: new Date("2026-12-04T00:00:00.000Z"),
            entryType: "WALK_IN",
            status: "WAITING",
            notifiedAt: null,
            createdAt: new Date("2026-12-04T12:10:00.000Z"),
          },
        ])
          // QM-64: then today's no-shows.
          .mockResolvedValueOnce([
            { id: "qe_9", tokenNumber: 5, patientName: "Asha", entryType: "ONLINE", updatedAt: new Date("2026-12-04T12:20:00.000Z") },
          ]),
      },
    } as unknown as ReturnType<typeof prismaModule.getPrisma>);

    const before = Date.now();
    const ok = await liveGet(
      new Request("http://localhost/api/v1/queue/live?locationId=loc_1", {
        headers: { Authorization: `Bearer ${token}` },
      }),
    );
    expect(ok.status).toBe(200);
    const body = await ok.json();
    // QM-189: the exact JSON, key order included, so the shared entry mapper changes nothing.
    expect(LiveQueueResponseSchema.safeParse(body).success).toBe(true);
    expect(JSON.stringify({ ...body, queueDate: "<today>", serverTime: "<serverTime>" })).toMatchInlineSnapshot(`"{"location":{"id":"loc_1","organizationId":"org_1","name":"OPD Counter 1","address":null,"timezone":"Asia/Kolkata","isQueueOpen":true,"closedForToday":false,"notifyThreshold":2,"createdAt":"2026-12-04T09:00:00.000Z"},"queueDate":"<today>","entries":[{"id":"qe_1","locationId":"loc_1","locationName":"OPD Counter 1","patientName":"Rohit","gender":null,"age":null,"tokenNumber":1,"queueDate":"2026-12-04","entryType":"ONLINE","status":"IN_PROGRESS","positionAhead":0,"notifiedAt":null,"createdAt":"2026-12-04T11:00:00.000Z"},{"id":"qe_2","locationId":"loc_1","locationName":"OPD Counter 1","patientName":"Meera","gender":"FEMALE","age":29,"tokenNumber":2,"queueDate":"2026-12-04","entryType":"WALK_IN","status":"WAITING","positionAhead":1,"notifiedAt":null,"createdAt":"2026-12-04T12:10:00.000Z"}],"missed":[{"id":"qe_9","tokenNumber":5,"patientName":"Asha","entryType":"ONLINE","missedAt":"2026-12-04T12:20:00.000Z"}],"serverTime":"<serverTime>"}"`);
    // QM-73: the server's time of the read, for the desk's new-arrival chime.
    expect(Date.parse(body.serverTime)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(body.serverTime)).toBeLessThanOrEqual(Date.now());
    expect(body.entries).toHaveLength(2);
    expect(body.entries[0].positionAhead).toBe(0);
    expect(body.entries[1].positionAhead).toBe(1);
    expect(body.entries[1].entryType).toBe("WALK_IN");
    expect(body.entries[0].phoneNumber).toBeUndefined();
    expect(body.entries[1].phoneNumber).toBeUndefined();
    // QM-64: today's no-shows are listed so the desk can bring a patient back.
    expect(body.missed).toEqual([
      { id: "qe_9", tokenNumber: 5, patientName: "Asha", entryType: "ONLINE", missedAt: "2026-12-04T12:20:00.000Z" },
    ]);
    // QM-62: the desk view closes out earlier queue days first.
    expect(expireStaleEntries).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: "loc_1" }));
  });

  it("returns 401 when Bearer token is missing", async () => {
    const res = await locationsGet(
      new Request("http://localhost/api/v1/queue/locations"),
    );
    expect(res.status).toBe(401);
  });

  it("handles SERVICE_PROVIDER locations with and without organizationId", async () => {
    const { token: noOrgToken } = await signAccessToken({
      sub: "sp_no_org",
      email: "noorg@clinic.example",
      role: "SERVICE_PROVIDER",
    });
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue(
      {} as unknown as ReturnType<typeof prismaModule.getPrisma>,
    );
    const noOrgRes = await locationsGet(
      new Request("http://localhost/api/v1/queue/locations", {
        headers: { Authorization: `Bearer ${noOrgToken}` },
      }),
    );
    expect(noOrgRes.status).toBe(200);
    expect((await noOrgRes.json()).locations).toEqual([]);

    const { token: orgToken } = await signAccessToken({
      sub: "sp_1",
      email: "owner@clinic.example",
      role: "SERVICE_PROVIDER",
      organizationId: "org_1",
    });
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
      serviceLocation: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: "loc_1",
            organizationId: "org_1",
            name: "Main Clinic",
            address: null,
            timezone: "Asia/Kolkata",
            isQueueOpen: true,
            closedOn: null,
            notifyThreshold: 2,
            createdAt: new Date("2026-12-04T09:00:00.000Z"),
          },
        ]),
      },
    } as unknown as ReturnType<typeof prismaModule.getPrisma>);

    const orgRes = await locationsGet(
      new Request("http://localhost/api/v1/queue/locations", {
        headers: { Authorization: `Bearer ${orgToken}` },
      }),
    );
    expect(orgRes.status).toBe(200);
    expect((await orgRes.json()).locations).toHaveLength(1);
  });

  it("blocks cross-org SERVICE_PROVIDER IDOR and unassigned OPERATOR on live & walk-in", async () => {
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

    const idorWalkIn = await walkInPost(
      new Request("http://localhost/api/v1/queue/walk-in", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${otherSpToken}`,
        },
        body: JSON.stringify({
          locationId: "loc_1",
          patientName: "Meera",
          phoneNumber: "+919876543210",
        }),
      }),
    );
    expect(idorWalkIn.status).toBe(404); // QM-130: like an unknown location

    const idorLive = await liveGet(
      new Request("http://localhost/api/v1/queue/live?locationId=loc_1", {
        headers: { Authorization: `Bearer ${otherSpToken}` },
      }),
    );
    expect(idorLive.status).toBe(404);

    const { token: unassignedOpToken } = await signAccessToken({
      sub: "op_other",
      email: "opother@clinic.example",
      role: "OPERATOR",
    });
    const unassignedLive = await liveGet(
      new Request("http://localhost/api/v1/queue/live?locationId=loc_1", {
        headers: { Authorization: `Bearer ${unassignedOpToken}` },
      }),
    );
    expect(unassignedLive.status).toBe(404);
  });

  it("returns 400 validation error, 404 location not found, and 429 rate limited on walk-in", async () => {
    const { token } = await signAccessToken({
      sub: "sp_1",
      email: "owner@clinic.example",
      role: "SERVICE_PROVIDER",
      organizationId: "org_1",
    });

    const badBody = await walkInPost(
      new Request("http://localhost/api/v1/queue/walk-in", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ locationId: "loc_1", patientName: "" }),
      }),
    );
    expect(badBody.status).toBe(400);

    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
      serviceLocation: {
        findFirst: vi.fn().mockResolvedValue(null),
      },
    } as unknown as ReturnType<typeof prismaModule.getPrisma>);

    const missingLoc = await liveGet(
      new Request("http://localhost/api/v1/queue/live?locationId=loc_missing", {
        headers: { Authorization: `Bearer ${token}` },
      }),
    );
    expect(missingLoc.status).toBe(404);

    // Exhaust walk-in rate limit (60 req/min)
    for (let i = 0; i < 60; i++) {
      await walkInPost(
        new Request("http://localhost/api/v1/queue/walk-in", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            locationId: "loc_missing",
            patientName: "Test",
            phoneNumber: "+919876543210",
          }),
        }),
      );
    }
    const rateLimited = await walkInPost(
      new Request("http://localhost/api/v1/queue/walk-in", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          locationId: "loc_missing",
          patientName: "Test",
          phoneNumber: "+919876543210",
        }),
      }),
    );
    expect(rateLimited.status).toBe(429);
  });
});
