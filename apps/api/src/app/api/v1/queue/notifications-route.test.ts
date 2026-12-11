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
        errorMessage: null,
        createdAt: "2026-12-04T12:00:00.000Z",
      },
    ]);
    // QM-161: the provider's message id (a Twilio SID or push id) is never returned.
    expect(body.notifications[0]).not.toHaveProperty("providerMessageId");
  });

  // QM-161: no app screen reads the provider's message id, so staff don't get it either.
  it("returns no provider message id to staff of the entry's location", async () => {
    const { token } = await signAccessToken({
      sub: "sp_1",
      email: "owner@clinic.example",
      role: "SERVICE_PROVIDER",
      organizationId: "org_1",
    });
    const findMany = vi.fn().mockResolvedValue([
      {
        id: "nl_1",
        queueEntryId: "qe_1",
        channel: "SMS",
        kind: "CALLED",
        status: "SENT",
        providerMessageId: "SM123",
        errorMessage: null,
        createdAt: new Date("2026-12-04T12:00:00.000Z"),
      },
    ]);
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
      queueEntry: { findUnique: vi.fn().mockResolvedValue({ id: "qe_1", userId: "u_1", locationId: "loc_1" }) },
      serviceLocation: {
        findFirst: vi.fn().mockResolvedValue({ id: "loc_1", organizationId: "org_1", deletedAt: null }),
      },
      notificationLog: { findMany },
    } as unknown as ReturnType<typeof prismaModule.getPrisma>);

    const res = await notificationsGet(
      new Request("http://localhost/api/v1/queue/qe_1/notifications", {
        headers: { Authorization: `Bearer ${token}` },
      }),
      { params: Promise.resolve({ id: "qe_1" }) },
    );
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toMatch(/SM123|providerMessageId/);
    expect(JSON.parse(text).notifications).toEqual([
      {
        id: "nl_1",
        queueEntryId: "qe_1",
        channel: "SMS",
        kind: "CALLED",
        status: "SENT",
        errorMessage: null,
        createdAt: "2026-12-04T12:00:00.000Z",
      },
    ]);
    // The column isn't read at all.
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(findMany.mock.calls[0]?.[0].select).not.toHaveProperty("providerMessageId");
  });

  // QM-151: rows written before the fix may hold a provider's or an error's raw text.
  it("answers only fixed error codes, whatever text an older row holds", async () => {
    const { token } = await signAccessToken({ sub: "u_1", email: "user@example.com", role: "USER" });
    const row = (id: string, errorMessage: string | null) => ({
      id,
      queueEntryId: "qe_1",
      channel: "PUSH",
      kind: "APPROACHING",
      status: errorMessage ? "FAILED" : "SENT",
      providerMessageId: null,
      errorMessage,
      createdAt: new Date("2026-12-04T12:00:00.000Z"),
    });
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
      queueEntry: { findUnique: vi.fn().mockResolvedValue({ id: "qe_1", userId: "u_1", locationId: "loc_1" }) },
      notificationLog: {
        findMany: vi.fn().mockResolvedValue([
          row("nl_leak", "connect ECONNREFUSED https://acct:hunter2@push-internal.example.net/v1?key=qmfake_9QxH7gLmN0pQrStUvWxYz0123456789abc"),
          row("nl_old_sms", "SMS_PROVIDER_NOT_CONFIGURED"),
          row("nl_4xx", "TWILIO_HTTP_401"),
          row("nl_5xx", "PUSH_HTTP_502"),
          row("nl_dispatch", "DISPATCH_ERROR"),
          row("nl_ok", null),
        ]),
      },
    } as unknown as ReturnType<typeof prismaModule.getPrisma>);

    const res = await notificationsGet(
      new Request("http://localhost/api/v1/queue/qe_1/notifications", { headers: { Authorization: `Bearer ${token}` } }),
      { params: Promise.resolve({ id: "qe_1" }) },
    );
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toMatch(/hunter2|example\.net|qmfake|ECONNREFUSED|TWILIO|_HTTP_/);
    const body = JSON.parse(text) as { notifications: Array<{ id: string; errorMessage: string | null }> };
    expect(Object.fromEntries(body.notifications.map((n) => [n.id, n.errorMessage]))).toEqual({
      nl_leak: "SEND_FAILED",
      nl_old_sms: "SMS_PROVIDER_NOT_CONFIGURED",
      nl_4xx: "PROVIDER_REJECTED",
      nl_5xx: "PROVIDER_UNAVAILABLE",
      nl_dispatch: "SEND_FAILED",
      nl_ok: null,
    });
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
