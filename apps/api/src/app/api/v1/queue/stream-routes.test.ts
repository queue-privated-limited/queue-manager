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
});
