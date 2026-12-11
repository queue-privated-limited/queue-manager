import { beforeEach, describe, expect, it, vi } from "vitest";
import { QUEUE_STREAM_MAX_LOCATIONS } from "@qm/shared";
import { signAccessToken } from "@/lib/auth/jwt";
import * as prismaModule from "@/lib/prisma";
import { publishQueueUpdate, queueUpdateListenerCount } from "@/lib/queue/events";
import { resetRateLimiterForTests } from "@/lib/rate-limit";
import { GET as streamGet } from "./stream/route";

describe("GET /api/v1/queue/stream (SSE)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    resetRateLimiterForTests();
  });

  it("returns 401 without Bearer token and 400 when locationId is missing", async () => {
    const unauth = await streamGet(
      new Request("http://localhost/api/v1/queue/stream?locationId=loc_1"),
    );
    expect(unauth.status).toBe(401);

    const { token } = await signAccessToken({
      sub: "u_1",
      email: "user@example.com",
      role: "USER",
    });
    const missing = await streamGet(
      new Request("http://localhost/api/v1/queue/stream", {
        headers: { Authorization: `Bearer ${token}` },
      }),
    );
    expect(missing.status).toBe(400);
  });

  it("enforces staff RBAC / IDOR on stream (404, like an unknown location, for unassigned OPERATOR / cross-org SP: QM-130)", async () => {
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

    const { token: opToken } = await signAccessToken({
      sub: "op_other",
      email: "op@clinic.example",
      role: "OPERATOR",
    });
    const opRes = await streamGet(
      new Request("http://localhost/api/v1/queue/stream?locationId=loc_1", {
        headers: { Authorization: `Bearer ${opToken}` },
      }),
    );
    expect(opRes.status).toBe(404);

    const { token: spToken } = await signAccessToken({
      sub: "sp_other",
      email: "other@clinic.example",
      role: "SERVICE_PROVIDER",
      organizationId: "org_other",
    });
    const spRes = await streamGet(
      new Request("http://localhost/api/v1/queue/stream?locationId=loc_1", {
        headers: { Authorization: `Bearer ${spToken}` },
      }),
    );
    expect(spRes.status).toBe(404);
  });

  it("returns 404 when location does not exist for USER", async () => {
    const { token } = await signAccessToken({
      sub: "u_1",
      email: "user@example.com",
      role: "USER",
    });

    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
      serviceLocation: {
        findMany: vi.fn().mockResolvedValue([]),
      },
    } as unknown as ReturnType<typeof prismaModule.getPrisma>);

    const res = await streamGet(
      new Request("http://localhost/api/v1/queue/stream?locationId=loc_missing", {
        headers: { Authorization: `Bearer ${token}` },
      }),
    );
    expect(res.status).toBe(404);
  });

  it("streams connected and queue.updated SSE frames without leaking PII", async () => {
    const { token } = await signAccessToken({
      sub: "u_1",
      email: "user@example.com",
      role: "USER",
    });

    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
      serviceLocation: {
        findMany: vi.fn().mockResolvedValue([{ id: "loc_1" }]),
      },
    } as unknown as ReturnType<typeof prismaModule.getPrisma>);

    const controller = new AbortController();
    const res = await streamGet(
      new Request("http://localhost/api/v1/queue/stream?locationId=loc_1", {
        headers: { Authorization: `Bearer ${token}` },
        signal: controller.signal,
      }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("text/event-stream");

    const reader = res.body!.getReader();
    const decoder = new TextDecoder();

    const first = await reader.read();
    // The padding below only works uncompressed.
    expect(res.headers.get("Cache-Control")).toContain("no-transform");
    const opening = decoder.decode(first.value);
    expect(opening).toContain("event: connected");
    // QM-107: the stream opens with at least 8 KB, as one comment frame ahead of `connected`, so
    // the proxy in front of the API does not hold back the small frames that follow.
    const [padding, connected] = opening.split("\n\n");
    expect(padding).toMatch(/^: +$/);
    expect(padding!.length).toBeGreaterThanOrEqual(8192);
    expect(connected).toMatch(/^event: connected\ndata: /);

    publishQueueUpdate("loc_1", "call_next");
    const second = await reader.read();
    const secondText = decoder.decode(second.value);
    expect(secondText).toContain("event: queue.updated");
    expect(secondText).toContain('"reason":"call_next"');
    expect(secondText).not.toContain("phoneNumber");

    controller.abort();
    await reader.cancel();
  });

  // QM-67: an open staff stream re-checks access, so it ends even when the removal happened elsewhere.
  it("ends an operator's stream at the next periodic check once the assignment is inactive", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      let assigned = true;
      vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
        serviceLocation: {
          findFirst: vi.fn().mockResolvedValue({ id: "loc_1", organizationId: "org_1", deletedAt: null }),
        },
        locationOperator: {
          findFirst: vi.fn(async () =>
            assigned ? { id: "lo_1", location: { id: "loc_1", organizationId: "org_1", deletedAt: null } } : null,
          ),
        },
      } as unknown as ReturnType<typeof prismaModule.getPrisma>);

      const { token } = await signAccessToken({ sub: "op_1", email: "op@clinic.example", role: "OPERATOR" });
      const res = await streamGet(
        new Request("http://localhost/api/v1/queue/stream?locationId=loc_1", {
          headers: { Authorization: `Bearer ${token}` },
        }),
      );
      expect(res.status).toBe(200);
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      expect(decoder.decode((await reader.read()).value)).toContain("event: connected");

      // Still assigned: the check passes and the stream stays open (the next frame is the ping).
      await vi.advanceTimersByTimeAsync(25_000);
      expect(decoder.decode((await reader.read()).value)).toContain("event: ping");

      assigned = false;
      await vi.advanceTimersByTimeAsync(25_000);
      let text = "";
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        text += decoder.decode(chunk.value);
      }
      expect(text).toContain("event: access.revoked");

      // Nothing more is delivered after the end.
      publishQueueUpdate("loc_1", "call_next");
      expect((await reader.read()).done).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ends a staff stream without calling it revoked when the access check itself fails", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const findFirst = vi.fn().mockResolvedValue({ id: "loc_1", organizationId: "org_1", deletedAt: null });
      vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
        serviceLocation: { findFirst },
      } as unknown as ReturnType<typeof prismaModule.getPrisma>);

      const { token } = await signAccessToken({
        sub: "sp_1",
        email: "owner@clinic.example",
        role: "SERVICE_PROVIDER",
        organizationId: "org_1",
      });
      const res = await streamGet(
        new Request("http://localhost/api/v1/queue/stream?locationId=loc_1", {
          headers: { Authorization: `Bearer ${token}` },
        }),
      );
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      expect(decoder.decode((await reader.read()).value)).toContain("event: connected");

      findFirst.mockRejectedValue(new Error("database unreachable"));
      await vi.advanceTimersByTimeAsync(25_000);
      let text = "";
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        text += decoder.decode(chunk.value);
      }
      expect(text).not.toContain("access.revoked");
    } finally {
      vi.useRealTimers();
    }
  });

  // QM-90: a visitor holds tickets at several clinics, and one stream carries all of them.
  describe("several locations in one visitor stream", () => {
    const visitor = () => signAccessToken({ sub: "u_1", email: "user@example.com", role: "USER" });
    /** Only these locations exist. Returns the lookup, which answers in the database's order, not the request's. */
    const mockLocations = (...existing: string[]) => {
      const findMany = vi.fn(async ({ where }: { where: { id: { in: string[] }; deletedAt: null } }) =>
        existing.filter((id) => where.id.in.includes(id)).map((id) => ({ id })),
      );
      vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
        serviceLocation: { findMany },
      } as unknown as ReturnType<typeof prismaModule.getPrisma>);
      return findMany;
    };
    const open = (query: string, token: string, signal?: AbortSignal) =>
      streamGet(
        new Request(`http://localhost/api/v1/queue/stream?${query}`, {
          headers: { Authorization: `Bearer ${token}` },
          signal,
        }),
      );

    it("delivers updates from every requested location, and from no other", async () => {
      mockLocations("loc_a", "loc_b", "loc_c");
      const { token } = await visitor();
      const controller = new AbortController();
      const res = await open("locationId=loc_a&locationId=loc_b", token, controller.signal);
      expect(res.status).toBe(200);
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      const connected = decoder.decode((await reader.read()).value);
      expect(connected).toContain("event: connected");
      expect(connected).toContain('"locationIds":["loc_a","loc_b"]');

      publishQueueUpdate("loc_c", "status");
      publishQueueUpdate("loc_b", "status");
      const fromB = decoder.decode((await reader.read()).value);
      expect(fromB).toContain('"locationId":"loc_b"');
      expect(fromB).not.toContain("loc_c");

      publishQueueUpdate("loc_a", "call_next");
      const fromA = decoder.decode((await reader.read()).value);
      expect(fromA).toContain('"locationId":"loc_a"');
      // Nothing about any patient: only which queue changed, why and when.
      expect(Object.keys(JSON.parse(fromA.split("data: ")[1]!)).sort()).toEqual(["locationId", "reason", "timestamp", "type"]);

      controller.abort();
      await reader.cancel();
    });

    it("checks every location in one query, leaves deleted ones out and keeps the order asked for", async () => {
      const findMany = mockLocations("loc_a", "loc_b", "loc_c");
      const { token } = await visitor();
      const controller = new AbortController();
      const res = await open("locationId=loc_c&locationId=loc_a", token, controller.signal);
      const reader = res.body!.getReader();
      expect(new TextDecoder().decode((await reader.read()).value)).toContain('"locationIds":["loc_c","loc_a"]');
      expect(findMany).toHaveBeenCalledTimes(1);
      expect(findMany).toHaveBeenCalledWith({
        // QM-81: the visitor filter: not deleted, clinic not deleted and approved.
        where: { id: { in: ["loc_c", "loc_a"] }, deletedAt: null, organization: { deletedAt: null, reviewStatus: "APPROVED" } },
        select: { id: true },
      });
      controller.abort();
      await reader.cancel();
    });

    it.each(["the request is aborted", "the reader cancels"] as const)(
      "stops listening to every location when %s",
      async (how) => {
        mockLocations("loc_a", "loc_b");
        const { token } = await visitor();
        const controller = new AbortController();
        const res = await open("locationId=loc_a&locationId=loc_b", token, controller.signal);
        const reader = res.body!.getReader();
        await reader.read();
        expect(queueUpdateListenerCount("loc_a")).toBe(1);
        expect(queueUpdateListenerCount("loc_b")).toBe(1);

        if (how === "the request is aborted") controller.abort();
        else await reader.cancel();
        expect(queueUpdateListenerCount("loc_a")).toBe(0);
        expect(queueUpdateListenerCount("loc_b")).toBe(0);
        if (how === "the request is aborted") await reader.cancel();
      },
    );

    it("leaves out a location that no longer exists, and is 404 only when none exists", async () => {
      mockLocations("loc_a");
      const { token } = await visitor();
      const controller = new AbortController();
      const res = await open("locationId=loc_gone&locationId=loc_a", token, controller.signal);
      expect(res.status).toBe(200);
      const reader = res.body!.getReader();
      expect(new TextDecoder().decode((await reader.read()).value)).toContain('"locationIds":["loc_a"]');
      controller.abort();
      await reader.cancel();

      const none = await open("locationId=loc_gone&locationId=loc_gone_2", token);
      expect(none.status).toBe(404);
    });

    it("counts a repeated location once and refuses more than the limit", async () => {
      mockLocations("loc_a");
      const { token } = await visitor();
      const controller = new AbortController();
      const repeated = await open("locationId=loc_a&locationId=loc_a", token, controller.signal);
      const reader = repeated.body!.getReader();
      expect(new TextDecoder().decode((await reader.read()).value)).toContain('"locationIds":["loc_a"]');
      controller.abort();
      await reader.cancel();

      const tooMany = Array.from({ length: QUEUE_STREAM_MAX_LOCATIONS + 1 }, (_, i) => `locationId=loc_${i}`).join("&");
      expect((await open(tooMany, token)).status).toBe(400);
    });

    it("keeps a staff stream to one location, checked as before", async () => {
      const findFirst = vi.fn().mockResolvedValue({ id: "loc_1", organizationId: "org_1", deletedAt: null });
      vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
        serviceLocation: { findFirst },
        locationOperator: { findFirst: vi.fn().mockResolvedValue(null) },
      } as unknown as ReturnType<typeof prismaModule.getPrisma>);
      const { token: owner } = await signAccessToken({
        sub: "sp_1",
        email: "owner@clinic.example",
        role: "SERVICE_PROVIDER",
        organizationId: "org_1",
      });
      expect((await open("locationId=loc_1&locationId=loc_2", owner)).status).toBe(400);
      expect(findFirst).not.toHaveBeenCalled();

      // An unassigned operator can't get in by naming a second location either.
      const { token: operator } = await signAccessToken({ sub: "op_other", email: "op@clinic.example", role: "OPERATOR" });
      expect((await open("locationId=loc_1&locationId=loc_2", operator)).status).toBe(400);
      expect((await open("locationId=loc_1", operator)).status).toBe(404);
    });
  });
});
