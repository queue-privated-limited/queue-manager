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

  it("validates range (400), missing location (404), and answers cross-org IDOR the same way (QM-130)", async () => {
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
    expect(idorLoc.status).toBe(404);
    expect(await idorLoc.json()).toEqual(await missingLoc.json());
  });

  const EMPTY_TOTALS = {
    totalEntries: 0,
    totalServed: 0,
    walkInCount: 0,
    onlineCount: 0,
    noShowCount: 0,
    cancelledCount: 0,
    expiredCount: 0,
    activeCount: 0,
    timedVisits: 0,
    waitSeconds: 0,
    serviceSeconds: 0,
  };

  // The SQL itself is checked against a real database in route.db.test.ts.
  it("returns the summary of the period's totals and writes AuditLog without PII", async () => {
    const { token } = await signAccessToken({
      sub: "sp_1",
      email: "owner@clinic.example",
      role: "SERVICE_PROVIDER",
      organizationId: "org_1",
    });

    const auditCreate = vi.fn().mockResolvedValue({ id: "aud_1" });
    const queryRaw = vi.fn().mockResolvedValue([
      {
        totalEntries: 6,
        totalServed: 2,
        walkInCount: 3,
        onlineCount: 3,
        noShowCount: 1,
        cancelledCount: 1,
        expiredCount: 1,
        activeCount: 1,
        timedVisits: 2,
        waitSeconds: 30 * 60, // waits of 12 and 18 minutes
        serviceSeconds: 20 * 60, // visits of 5 and 15 minutes
      },
    ]);

    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
      serviceLocation: {
        findFirst: vi.fn().mockResolvedValue({
          id: "loc_1",
          organizationId: "org_1",
        }),
      },
      $queryRaw: queryRaw,
      auditLog: { create: auditCreate },
    } as unknown as ReturnType<typeof prismaModule.getPrisma>);

    const res = await insightsGet(
      new Request("http://localhost/api/v1/insights?locationId=loc_1&range=30d", {
        headers: { Authorization: `Bearer ${token}` },
      }),
    );
    expect(res.status).toBe(200);
    // Scoped to the caller's organization and the location, over 30 clinic days.
    const values = JSON.stringify(queryRaw.mock.calls[0]?.slice(1));
    expect(values).toContain('"org_1"');
    expect(values).toContain('"loc_1"');
    expect(values).toContain("30");
    const body = await res.json();
    expect(body.insights).toEqual({
      range: "30d",
      locationId: "loc_1",
      totalEntries: 6,
      totalServed: 2,
      walkInCount: 3,
      onlineCount: 3,
      noShowCount: 1,
      cancelledCount: 1,
      expiredCount: 1,
      activeCount: 1,
      noShowRate: 0.3333, // 1 of the 3 turns that came up (2 served + 1 no-show)
      timedVisitCount: 2,
      avgWaitMinutes: 15,
      avgServiceMinutes: 10,
    });
    expect(auditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorId: "sp_1",
        action: "INSIGHTS_VIEWED",
        entityId: "org_1",
      }),
    });
  });

  it("returns null averages and a zero rate when empty", async () => {
    const { token } = await signAccessToken({
      sub: "sp_1",
      email: "owner@clinic.example",
      role: "SERVICE_PROVIDER",
      organizationId: "org_1",
    });

    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
      $queryRaw: vi.fn().mockResolvedValue([EMPTY_TOTALS]),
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
      activeCount: 0,
      noShowRate: 0,
      timedVisitCount: 0,
      avgWaitMinutes: null,
      avgServiceMinutes: null,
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
      $queryRaw: vi.fn().mockResolvedValue([EMPTY_TOTALS]),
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

});
