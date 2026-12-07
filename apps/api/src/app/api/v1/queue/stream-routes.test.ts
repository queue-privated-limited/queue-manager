import { beforeEach, describe, expect, it, vi } from "vitest";
import { signAccessToken } from "@/lib/auth/jwt";
import * as prismaModule from "@/lib/prisma";
import { publishQueueUpdate } from "@/lib/queue/events";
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

  it("enforces staff RBAC / IDOR on stream (403 for unassigned OPERATOR / cross-org SP)", async () => {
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
    expect(opRes.status).toBe(403);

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
    expect(spRes.status).toBe(403);
  });

  it("returns 404 when location does not exist for USER", async () => {
    const { token } = await signAccessToken({
      sub: "u_1",
      email: "user@example.com",
      role: "USER",
    });

    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
      serviceLocation: {
        findFirst: vi.fn().mockResolvedValue(null),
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
        findFirst: vi.fn().mockResolvedValue({ id: "loc_1" }),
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
    expect(decoder.decode(first.value)).toContain("event: connected");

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
          findFirst: vi.fn(async () => (assigned ? { id: "lo_1" } : null)),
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
});
