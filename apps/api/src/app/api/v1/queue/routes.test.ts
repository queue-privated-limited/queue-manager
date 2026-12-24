import { beforeEach, describe, expect, it, vi } from "vitest";
import { ACTIVE_TICKET_LIMIT_MESSAGE, MAX_ACTIVE_TICKETS, MyQueueResponseSchema } from "@qm/shared";
import { getLocationQueueDate } from "@/lib/queue/date";
import { signAccessToken } from "@/lib/auth/jwt";
import * as prismaModule from "@/lib/prisma";
import * as lifecycleModule from "@/lib/queue/lifecycle";
import { resetRateLimiterForTests } from "@/lib/rate-limit";
import { POST as joinPost } from "./join/route";
import { GET as myGet } from "./my/route";
import { POST as cancelPost } from "./[id]/cancel/route";

// Day-close expiry (QM-62) has its own tests (lib/queue/expire.test.ts); stub it here.
vi.mock("@/lib/queue/expire", () => ({
  expireStaleEntries: vi.fn(async () => ({ expired: 0 })),
  expireLocationEntries: vi.fn(async () => ({ expired: 0 })),
}));

describe("USER Queue API routes", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    resetRateLimiterForTests();
  });

  it("rejects POST /api/v1/queue/join for OPERATOR and SERVICE_PROVIDER", async () => {
    for (const role of ["OPERATOR", "SERVICE_PROVIDER"] as const) {
      const { token } = await signAccessToken({
        sub: "u_1",
        email: "staff@clinic.example",
        role,
      });

      const res = await joinPost(
        new Request("http://localhost/api/v1/queue/join", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            locationId: "loc_1",
            idempotencyKey: "idem-12345678",
          }),
        }),
      );
      expect(res.status).toBe(403);
    }
  });

  it("returns 201 on new queue join and 200 on idempotent replay", async () => {
    const { token } = await signAccessToken({
      sub: "u_1",
      email: "rohit@example.com",
      role: "USER",
    });

    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
      user: {
        findUnique: vi.fn().mockResolvedValue({
          id: "u_1",
          name: "Rohit",
          phone: "+919876543210",
          // QM-214: alerts need the account's phone verified.
          phoneVerifiedAt: new Date("2026-12-01T00:00:00.000Z"),
          deletedAt: null,
        }),
      },
    } as unknown as ReturnType<typeof prismaModule.getPrisma>);

    const sampleEntry = {
      id: "qe_1",
      locationId: "loc_1",
      locationName: "Andheri West OPD",
      patientName: "Rohit",
      tokenNumber: 4,
      queueDate: new Date("2026-12-04T00:00:00.000Z"),
      entryType: "ONLINE" as const,
      status: "WAITING" as const,
      smsConsent: true,
      notifiedAt: null,
      createdAt: new Date("2026-12-04T12:00:00.000Z"),
    };

    vi.spyOn(lifecycleModule, "admitEntry")
      .mockResolvedValueOnce({
        ok: true,
        replayed: false,
        entry: sampleEntry,
        positionAhead: 3,
      })
      .mockResolvedValueOnce({
        ok: true,
        replayed: true,
        entry: sampleEntry,
        positionAhead: 3,
      });

    const makeReq = () =>
      new Request("http://localhost/api/v1/queue/join", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          locationId: "loc_1",
          smsConsent: true,
          idempotencyKey: "idem-12345678",
        }),
      });

    const first = await joinPost(makeReq());
    expect(first.status).toBe(201);
    const firstBody = await first.json();
    // QM-189: the exact JSON, key order included, so the shared entry mapper changes nothing.
    expect(JSON.stringify(firstBody.entry)).toMatchInlineSnapshot(`"{"id":"qe_1","locationId":"loc_1","locationName":"Andheri West OPD","patientName":"Rohit","tokenNumber":4,"queueDate":"2026-12-04","entryType":"ONLINE","status":"WAITING","positionAhead":3,"smsConsent":true,"notifiedAt":null,"createdAt":"2026-12-04T12:00:00.000Z"}"`);
    expect(firstBody.entry.tokenNumber).toBe(4);
    expect(firstBody.entry.positionAhead).toBe(3);

    const replay = await joinPost(makeReq());
    expect(replay.status).toBe(200);
  });

  it("returns 409 when queue is closed or duplicate active entry exists", async () => {
    const { token } = await signAccessToken({
      sub: "u_1",
      email: "rohit@example.com",
      role: "USER",
    });

    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
      user: {
        findUnique: vi.fn().mockResolvedValue({
          id: "u_1",
          name: "Rohit",
          phone: "+919876543210",
          deletedAt: null,
        }),
      },
    } as unknown as ReturnType<typeof prismaModule.getPrisma>);

    vi.spyOn(lifecycleModule, "admitEntry").mockResolvedValueOnce({
      ok: false,
      status: 409,
      code: "QUEUE_CLOSED",
      message: "Queue is currently closed",
    });

    const res = await joinPost(
      new Request("http://localhost/api/v1/queue/join", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          locationId: "loc_1",
          idempotencyKey: "idem-12345678",
        }),
      }),
    );
    expect(res.status).toBe(409);
  });

  it("answers a join past the active-ticket cap with 409 ACTIVE_TICKET_LIMIT and its limit (QM-74)", async () => {
    const { token } = await signAccessToken({ sub: "u_1", email: "rohit@example.com", role: "USER" });
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
      user: {
        findUnique: vi.fn().mockResolvedValue({ id: "u_1", name: "Rohit", phone: "+919876543210", deletedAt: null }),
      },
    } as unknown as ReturnType<typeof prismaModule.getPrisma>);
    vi.spyOn(lifecycleModule, "admitEntry").mockResolvedValueOnce({
      ok: false,
      status: 409,
      code: "ACTIVE_TICKET_LIMIT",
      message: ACTIVE_TICKET_LIMIT_MESSAGE,
      details: { limit: MAX_ACTIVE_TICKETS },
    });

    const res = await joinPost(
      new Request("http://localhost/api/v1/queue/join", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ locationId: "loc_4", idempotencyKey: "idem-87654321" }),
      }),
    );
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: { code: "ACTIVE_TICKET_LIMIT", message: ACTIVE_TICKET_LIMIT_MESSAGE, details: { limit: MAX_ACTIVE_TICKETS } },
    });
  });

  it("lists user queue entries with live positionAhead on GET /api/v1/queue/my", async () => {
    const { token } = await signAccessToken({
      sub: "u_1",
      email: "rohit@example.com",
      role: "USER",
    });

    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
      queueEntry: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: "qe_1",
            locationId: "loc_1",
            patientName: "Rohit",
            tokenNumber: 5,
            queueDate: getLocationQueueDate("Asia/Kolkata"),
            entryType: "ONLINE",
            status: "WAITING",
            smsConsent: false,
            notifiedAt: null,
            createdAt: new Date("2026-12-04T12:00:00.000Z"),
            updatedAt: new Date("2026-12-04T12:30:00.000Z"),
            location: { name: "Andheri West OPD", timezone: "Asia/Kolkata" },
          },
        ]),
        count: vi.fn().mockResolvedValue(2),
      },
    } as unknown as ReturnType<typeof prismaModule.getPrisma>);

    const res = await myGet(
      new Request("http://localhost/api/v1/queue/my", {
        headers: { Authorization: `Bearer ${token}` },
      }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    // QM-189: the exact JSON, key order included, so the shared entry mapper changes nothing.
    expect(MyQueueResponseSchema.safeParse(body).success).toBe(true);
    expect(JSON.stringify(body.entries.map((e: object) => ({ ...e, queueDate: "<today>" })))).toMatchInlineSnapshot(`"[{"id":"qe_1","locationId":"loc_1","locationName":"Andheri West OPD","patientName":"Rohit","tokenNumber":5,"queueDate":"<today>","entryType":"ONLINE","status":"WAITING","positionAhead":2,"smsConsent":false,"notifiedAt":null,"calledAt":null,"createdAt":"2026-12-04T12:00:00.000Z","updatedAt":"2026-12-04T12:30:00.000Z"}]"`);
    expect(body.entries[0].positionAhead).toBe(2);
    expect(body.entries[0].locationName).toBe("Andheri West OPD");
    // QM-57: the visitor's own consent choice, so the ticket can say whether alerts are on.
    expect(body.entries[0].smsConsent).toBe(false);
    // QM-63: lets the app order visits by when they ended, not when they started.
    expect(body.entries[0].updatedAt).toBe("2026-12-04T12:30:00.000Z");
  });

  // QM-62: a ticket left over from an earlier queue day comes back closed, not live.
  it("expires a visitor's ticket from an earlier queue day instead of showing it as active", async () => {
    const { token } = await signAccessToken({ sub: "u_1", email: "rohit@example.com", role: "USER" });
    const stale = new Date("2026-12-04T00:00:00.000Z");
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
      queueEntry: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: "qe_old",
            locationId: "loc_1",
            patientName: "Rohit",
            tokenNumber: 7,
            queueDate: stale,
            entryType: "ONLINE",
            status: "WAITING",
            smsConsent: false,
            notifiedAt: null,
            createdAt: new Date("2026-12-04T12:00:00.000Z"),
            updatedAt: new Date("2026-12-04T12:00:00.000Z"),
            location: { name: "Andheri West OPD", timezone: "Asia/Kolkata" },
          },
        ]),
        count: vi.fn().mockResolvedValue(3),
      },
    } as unknown as ReturnType<typeof prismaModule.getPrisma>);
    const expireMod = await import("@/lib/queue/expire");
    const res = await myGet(new Request("http://localhost/api/v1/queue/my", { headers: { Authorization: `Bearer ${token}` } }));
    const body = await res.json();
    expect(body.entries[0].status).toBe("EXPIRED");
    expect(body.entries[0].positionAhead).toBe(0);
    expect(expireMod.expireStaleEntries).toHaveBeenCalledWith(expect.anything(), { id: "loc_1", timezone: "Asia/Kolkata" });
  });

  it("answers another user's cancel like an unknown entry (IDOR, QM-150) and maps the owner's cancel", async () => {
    const { token } = await signAccessToken({
      sub: "u_1",
      email: "rohit@example.com",
      role: "USER",
    });

    const prisma = { marker: "db" } as unknown as ReturnType<typeof prismaModule.getPrisma>;
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue(prisma);
    const cancel = vi
      .spyOn(lifecycleModule, "cancelOwnEntry")
      .mockResolvedValueOnce({ ok: false, status: 404, code: "ENTRY_NOT_FOUND", message: "Queue entry not found" })
      .mockResolvedValueOnce({
        ok: true,
        entry: {
          id: "qe_1",
          locationId: "loc_1",
          userId: "u_1",
          queueDate: new Date("2026-12-04T00:00:00.000Z"),
          tokenNumber: 4,
          patientName: "Rohit",
          phoneNumber: "+919876543210",
          entryType: "ONLINE",
          status: "CANCELLED",
          createdAt: new Date("2026-12-04T12:00:00.000Z"),
          location: { name: "Andheri West OPD" },
        },
      } as never);

    const idor = await cancelPost(
      new Request("http://localhost/api/v1/queue/qe_other/cancel", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      }),
      { params: Promise.resolve({ id: "qe_other" }) },
    );
    expect(idor.status).toBe(404);
    expect(await idor.json()).toEqual({ error: { code: "ENTRY_NOT_FOUND", message: "Queue entry not found" } });
    expect(cancel).toHaveBeenNthCalledWith(1, prisma, "qe_other", "u_1");

    const ok = await cancelPost(
      new Request("http://localhost/api/v1/queue/qe_1/cancel", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      }),
      { params: Promise.resolve({ id: "qe_1" }) },
    );
    expect(ok.status).toBe(200);
    const okBody = await ok.json();
    // QM-189: the exact JSON, key order included, so the shared entry mapper changes nothing.
    expect(JSON.stringify(okBody.entry)).toMatchInlineSnapshot(`"{"id":"qe_1","locationId":"loc_1","locationName":"Andheri West OPD","queueDate":"2026-12-04","tokenNumber":4,"patientName":"Rohit","entryType":"ONLINE","status":"CANCELLED","positionAhead":0,"createdAt":"2026-12-04T12:00:00.000Z"}"`);
    expect(okBody.entry).toEqual({
      id: "qe_1",
      locationId: "loc_1",
      locationName: "Andheri West OPD",
      queueDate: "2026-12-04",
      tokenNumber: 4,
      patientName: "Rohit",
      entryType: "ONLINE",
      status: "CANCELLED",
      positionAhead: 0,
      createdAt: "2026-12-04T12:00:00.000Z",
    });
    expect(cancel).toHaveBeenNthCalledWith(2, prisma, "qe_1", "u_1");
  });

  it("returns 400 PHONE_REQUIRED when user has no phone on file and none provided", async () => {
    const { token } = await signAccessToken({
      sub: "u_1",
      email: "rohit@example.com",
      role: "USER",
    });

    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
      user: {
        findUnique: vi.fn().mockResolvedValue({
          id: "u_1",
          name: "Rohit",
          phone: null,
          deletedAt: null,
        }),
      },
    } as unknown as ReturnType<typeof prismaModule.getPrisma>);

    const res = await joinPost(
      new Request("http://localhost/api/v1/queue/join", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          locationId: "loc_1",
          idempotencyKey: "idem-12345678",
        }),
      }),
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("PHONE_REQUIRED");
  });

  // QM-33: phones stored before E.164 validation are normalized at join, and an invalid one
  // gets a clear "update your phone" error instead of being sent to the SMS provider.
  async function joinWithStoredPhone(phone: string) {
    const { token } = await signAccessToken({ sub: "u_1", email: "rohit@example.com", role: "USER" });
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
      user: { findUnique: vi.fn().mockResolvedValue({ id: "u_1", name: "Rohit", phone, deletedAt: null }) },
    } as unknown as ReturnType<typeof prismaModule.getPrisma>);
    const allocate = vi.spyOn(lifecycleModule, "admitEntry").mockResolvedValue({
      ok: true,
      replayed: false,
      entry: {
        id: "qe_9", locationId: "loc_1", locationName: "Andheri West OPD", patientName: "Rohit", tokenNumber: 9,
        queueDate: new Date("2026-12-05T00:00:00.000Z"), entryType: "ONLINE" as const, status: "WAITING" as const,
        smsConsent: false, notifiedAt: null, createdAt: new Date("2026-12-05T10:00:00.000Z"),
      },
      positionAhead: 0,
    });
    const res = await joinPost(
      new Request("http://localhost/api/v1/queue/join", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ locationId: "loc_1", idempotencyKey: "idem-legacy-1" }),
      }),
    );
    return { res, allocate };
  }

  it("normalizes a legacy stored phone to E.164 before allocating (QM-33)", async () => {
    const { res, allocate } = await joinWithStoredPhone("78788 98989");
    expect(res.status).toBe(201);
    expect(allocate.mock.calls[0]?.[1]).toMatchObject({ phoneNumber: "+917878898989" });
  });

  it("scopes the idempotency key to the account (QM-152) and admits as the visitor's own online join", async () => {
    const { allocate } = await joinWithStoredPhone("+919876543210");
    expect(allocate.mock.calls[0]?.[1]).toEqual({
      locationId: "loc_1",
      userId: "u_1",
      patientName: "Rohit",
      phoneNumber: "+919876543210",
      smsConsent: false,
      entryType: "ONLINE",
      idempotencyKey: "join:u_1:idem-legacy-1",
      actorId: "u_1",
      visitorJoin: true,
    });
  });

  it("asks the user to update an invalid stored phone instead of using it (QM-33)", async () => {
    const { res, allocate } = await joinWithStoredPhone("abc-defg");
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("PHONE_INVALID");
    expect(body.error.message).toMatch(/Profile/);
    expect(allocate).not.toHaveBeenCalled();
  });

  it("answers the lifecycle's 409 for an entry that is no longer active", async () => {
    const { token } = await signAccessToken({
      sub: "u_1",
      email: "rohit@example.com",
      role: "USER",
    });
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({} as ReturnType<typeof prismaModule.getPrisma>);
    vi.spyOn(lifecycleModule, "cancelOwnEntry").mockResolvedValueOnce({
      ok: false,
      status: 409,
      code: "INVALID_TRANSITION",
      message: "Cannot cancel queue entry in status COMPLETED",
    });

    const inactive = await cancelPost(
      new Request("http://localhost/api/v1/queue/qe_done/cancel", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      }),
      { params: Promise.resolve({ id: "qe_done" }) },
    );
    expect(inactive.status).toBe(409);
    expect(await inactive.json()).toEqual({
      error: { code: "INVALID_TRANSITION", message: "Cannot cancel queue entry in status COMPLETED" },
    });
  });
});
