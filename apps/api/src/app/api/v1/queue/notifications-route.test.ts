import { beforeEach, describe, expect, it, vi } from "vitest";
import { signAccessToken } from "@/lib/auth/jwt";
import * as prismaModule from "@/lib/prisma";
import { GET as notificationsGet } from "./[id]/notifications/route";

describe("GET /api/v1/queue/[id]/notifications", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("returns 401 unauthenticated and 404 when entry is missing", async () => {
    const unauth = await notificationsGet(
      new Request("http://localhost/api/v1/queue/qe_1/notifications"),
      { params: Promise.resolve({ id: "qe_1" }) },
    );
    expect(unauth.status).toBe(401);

    const { token } = await signAccessToken({
      sub: "u_1",
      email: "user@example.com",
      role: "USER",
    });
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
      queueEntry: { findUnique: vi.fn().mockResolvedValue(null) },
    } as unknown as ReturnType<typeof prismaModule.getPrisma>);

    const missing = await notificationsGet(
      new Request("http://localhost/api/v1/queue/qe_missing/notifications", {
        headers: { Authorization: `Bearer ${token}` },
      }),
      { params: Promise.resolve({ id: "qe_missing" }) },
    );
    expect(missing.status).toBe(404);
  });

  it("answers another user's entry like an unknown one (QM-150) and returns NotificationLogDto[] for owner USER", async () => {
    const { token } = await signAccessToken({
      sub: "u_1",
      email: "user@example.com",
      role: "USER",
    });

    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
      queueEntry: {
        findUnique: vi
          .fn()
          .mockResolvedValueOnce({ id: "qe_other", userId: "u_2", locationId: "loc_1" })
          .mockResolvedValueOnce({ id: "qe_1", userId: "u_1", locationId: "loc_1" }),
      },
      notificationLog: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: "nl_1",
            queueEntryId: "qe_1",
            channel: "SMS",
            status: "SENT",
            providerMessageId: "SM123",
            errorMessage: null,
            createdAt: new Date("2026-12-04T12:00:00.000Z"),
          },
        ]),
      },
    } as unknown as ReturnType<typeof prismaModule.getPrisma>);

    const idor = await notificationsGet(
      new Request("http://localhost/api/v1/queue/qe_other/notifications", {
        headers: { Authorization: `Bearer ${token}` },
      }),
      { params: Promise.resolve({ id: "qe_other" }) },
    );
    expect(idor.status).toBe(404);
    expect(await idor.json()).toMatchObject({ error: { code: "ENTRY_NOT_FOUND" } });

    const ok = await notificationsGet(
      new Request("http://localhost/api/v1/queue/qe_1/notifications", {
        headers: { Authorization: `Bearer ${token}` },
      }),
      { params: Promise.resolve({ id: "qe_1" }) },
    );
    expect(ok.status).toBe(200);
    const body = await ok.json();
    expect(body.notifications).toEqual([
      {
        id: "nl_1",
        queueEntryId: "qe_1",
        channel: "SMS",
        status: "SENT",
        providerMessageId: "SM123",
        errorMessage: null,
        createdAt: "2026-12-04T12:00:00.000Z",
      },
    ]);
  });

  it("enforces staff location access on GET /notifications", async () => {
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
          userId: "u_1",
          locationId: "loc_1",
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

    const res = await notificationsGet(
      new Request("http://localhost/api/v1/queue/qe_1/notifications", {
        headers: { Authorization: `Bearer ${token}` },
      }),
      { params: Promise.resolve({ id: "qe_1" }) },
    );
    expect(res.status).toBe(404); // QM-130: like an unknown entry
    expect((await res.json()).error.code).toBe("ENTRY_NOT_FOUND");
  });
});
