import { afterEach, describe, expect, it, vi } from "vitest";
import * as prismaModule from "@/lib/prisma";
import { GET, READY_TIMEOUT_MS } from "./route";

// QM-66: readiness reflects the database, so an outage is noticed and alerted on.
describe("GET /api/v1/health/ready", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("is ready when the database answers", async () => {
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({ $queryRaw: vi.fn(async () => [{ "?column?": 1 }]) } as never);
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok", db: "connected" });
  });

  it("fails when the database is unreachable, without leaking the error", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({
      $queryRaw: vi.fn(async () => {
        throw new Error("connect ECONNREFUSED postgres://secret@db");
      }),
    } as never);
    const res = await GET();
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body).toEqual({ status: "unavailable", db: "unreachable" });
    expect(JSON.stringify(body)).not.toContain("secret");
  });

  it("fails when DATABASE_URL is missing", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(prismaModule, "getPrisma").mockImplementation(() => {
      throw new Error("DATABASE_URL environment variable is required");
    });
    expect((await GET()).status).toBe(503);
  });

  it("fails when the database hangs past the timeout", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue({ $queryRaw: vi.fn(() => new Promise(() => undefined)) } as never);
    const pending = GET();
    await vi.advanceTimersByTimeAsync(READY_TIMEOUT_MS + 1);
    expect((await pending).status).toBe(503);
  });
});
