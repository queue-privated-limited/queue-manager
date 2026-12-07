import { beforeEach, describe, expect, it, vi } from "vitest";
import { signAccessToken } from "@/lib/auth/jwt";
import * as prismaModule from "@/lib/prisma";
import { resetRateLimiterForTests } from "@/lib/rate-limit";
import { GET as insightsGet } from "./route";

describe("GET /api/v1/insights", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    resetRateLimiterForTests();
  });

  it("blocks unauthenticated (401), USER (403), and OPERATOR (403)", async () => {
    const unauth = await insightsGet(
      new Request("http://localhost/api/v1/insights"),
    );
    expect(unauth.status).toBe(401);

    for (const role of ["USER", "OPERATOR"] as const) {
      const { token } = await signAccessToken({
        sub: "u_1",
        email: "test@example.com",
        role,
      });
      const res = await insightsGet(
        new Request("http://localhost/api/v1/insights", {
          headers: { Authorization: `Bearer ${token}` },
        }),
      );
      expect(res.status).toBe(403);
    }
  });

  it("validates range (400), missing location (404), and cross-org IDOR (403)", async () => {
    const { token } = await signAccessToken({
      sub: "sp_1",
      email: "owner@clinic.example",
      role: "SERVICE_PROVIDER",
      organizationId: "org_1",
    });

    const badRange = await insightsGet(
      new Request("http://localhost/api/v1/insights?range=90d", {
        headers: { Authorization: `Bearer ${token}` },
      }),
    );
    expect(badRange.status).toBe(400);

    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
      serviceLocation: {
        findFirst: vi
          .fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({ id: "loc_other", organizationId: "org_other" }),
      },
    } as unknown as ReturnType<typeof prismaModule.getPrisma>);

    const missingLoc = await insightsGet(
      new Request("http://localhost/api/v1/insights?locationId=loc_missing", {
        headers: { Authorization: `Bearer ${token}` },
      }),
    );
    expect(missingLoc.status).toBe(404);

    const idorLoc = await insightsGet(
      new Request("http://localhost/api/v1/insights?locationId=loc_other", {
        headers: { Authorization: `Bearer ${token}` },
      }),
    );
    expect(idorLoc.status).toBe(403);
  });

  it("computes accurate KPIs and writes AuditLog without PII", async () => {
    const { token } = await signAccessToken({
      sub: "sp_1",
      email: "owner@clinic.example",
      role: "SERVICE_PROVIDER",
      organizationId: "org_1",
    });

    const auditCreate = vi.fn().mockResolvedValue({ id: "aud_1" });
    const t0 = new Date("2026-12-04T10:00:00.000Z");
    const t1 = new Date("2026-12-04T10:12:00.000Z"); // 12m
    const t2 = new Date("2026-12-04T10:18:00.000Z"); // 18m

    const findMany = vi.fn().mockResolvedValue([
      { entryType: "ONLINE", status: "COMPLETED", createdAt: t0, completedAt: t1 },
      { entryType: "WALK_IN", status: "COMPLETED", createdAt: t0, completedAt: t2 },
      { entryType: "WALK_IN", status: "NO_SHOW", createdAt: t0, completedAt: null },
      { entryType: "ONLINE", status: "CANCELLED", createdAt: t0, completedAt: null },
    ]);

    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
      serviceLocation: {
        findFirst: vi.fn().mockResolvedValue({
          id: "loc_1",
          organizationId: "org_1",
        }),
      },
      queueEntry: { findMany },
      auditLog: { create: auditCreate },
    } as unknown as ReturnType<typeof prismaModule.getPrisma>);

    const res = await insightsGet(
      new Request("http://localhost/api/v1/insights?locationId=loc_1&range=30d", {
        headers: { Authorization: `Bearer ${token}` },
      }),
    );
    expect(res.status).toBe(200);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: {
          entryType: true,
          status: true,
          createdAt: true,
          completedAt: true,
        },
      }),
    );
    const body = await res.json();
    expect(body.insights).toEqual({
      range: "30d",
      locationId: "loc_1",
      totalEntries: 4,
      totalServed: 2,
      walkInCount: 2,
      onlineCount: 2,
      noShowCount: 1,
      cancelledCount: 1,
      expiredCount: 0,
      noShowRate: 0.25,
      avgWaitMinutes: 15,
    });
    expect(auditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorId: "sp_1",
        action: "INSIGHTS_VIEWED",
        entityId: "org_1",
      }),
    });
  });

  it("returns avgWaitMinutes: null and zero rates when empty", async () => {
    const { token } = await signAccessToken({
      sub: "sp_1",
      email: "owner@clinic.example",
      role: "SERVICE_PROVIDER",
      organizationId: "org_1",
    });

    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
      queueEntry: { findMany: vi.fn().mockResolvedValue([]) },
      auditLog: { create: vi.fn().mockResolvedValue({ id: "aud_2" }) },
    } as unknown as ReturnType<typeof prismaModule.getPrisma>);

    const res = await insightsGet(
      new Request("http://localhost/api/v1/insights", {
        headers: { Authorization: `Bearer ${token}` },
      }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.insights).toEqual({
      range: "7d",
      locationId: null,
      totalEntries: 0,
      totalServed: 0,
      walkInCount: 0,
      onlineCount: 0,
      noShowCount: 0,
      cancelledCount: 0,
      expiredCount: 0,
      noShowRate: 0,
      avgWaitMinutes: null,
    });
  });

  it("blocks SERVICE_PROVIDER without organizationId (403) and enforces rate limit (429)", async () => {
    const { token: noOrgToken } = await signAccessToken({
      sub: "sp_noorg",
      email: "noorg@clinic.example",
      role: "SERVICE_PROVIDER",
    });

    const noOrgRes = await insightsGet(
      new Request("http://localhost/api/v1/insights", {
        headers: { Authorization: `Bearer ${noOrgToken}` },
      }),
    );
    expect(noOrgRes.status).toBe(403);

    const { token } = await signAccessToken({
      sub: "sp_rl",
      email: "rl@clinic.example",
      role: "SERVICE_PROVIDER",
      organizationId: "org_1",
    });
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
      queueEntry: { findMany: vi.fn().mockResolvedValue([]) },
      auditLog: { create: vi.fn().mockResolvedValue({ id: "aud_rl" }) },
    } as unknown as ReturnType<typeof prismaModule.getPrisma>);

    for (let i = 0; i < 60; i++) {
      await insightsGet(
        new Request("http://localhost/api/v1/insights", {
          headers: { Authorization: `Bearer ${token}` },
        }),
      );
    }
    const limited = await insightsGet(
      new Request("http://localhost/api/v1/insights", {
        headers: { Authorization: `Bearer ${token}` },
      }),
    );
    expect(limited.status).toBe(429);
  });

  it("handles COMPLETED without completedAt, negative duration clamping, and active statuses", async () => {
    const { computeInsightsSummary } = await import("@/lib/insights/compute");
    const t0 = new Date("2026-12-04T10:00:00.000Z");
    const earlier = new Date("2026-12-04T09:50:00.000Z");

    const summary = computeInsightsSummary(
      [
        { entryType: "ONLINE", status: "COMPLETED", createdAt: t0, completedAt: null },
        { entryType: "WALK_IN", status: "COMPLETED", createdAt: t0, completedAt: earlier },
        { entryType: "ONLINE", status: "WAITING", createdAt: t0, completedAt: null },
      ],
      "7d",
      null,
    );
    expect(summary).toEqual({
      range: "7d",
      locationId: null,
      totalEntries: 3,
      totalServed: 2,
      walkInCount: 1,
      onlineCount: 2,
      noShowCount: 0,
      cancelledCount: 0,
      expiredCount: 0,
      noShowRate: 0,
      avgWaitMinutes: 0,
    });
  });
});
