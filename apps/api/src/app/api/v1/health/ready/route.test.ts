import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as prismaModule from "@/lib/prisma";
import { GET, READY_TIMEOUT_MS } from "./route";

const BUNDLED = ["20261204121642_init", "20261208090000_add_location_closed_on"];

/** A database that has the migrations table and has finished `applied`. */
const databaseWith = (applied: string[], tablePresent = true) => ({
  $queryRaw: vi
    .fn()
    .mockResolvedValueOnce([{ present: tablePresent }])
    .mockResolvedValueOnce(applied.map((migration_name) => ({ migration_name }))),
});

// QM-66: readiness reflects the database, so an outage is noticed and alerted on.
// QM-106: it also fails when the database has not had every migration the build ships with.
describe("GET /api/v1/health/ready", () => {
  beforeEach(() => {
    vi.stubEnv("QM_BUNDLED_MIGRATIONS", BUNDLED.join(","));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it("is ready when the database has every migration the build ships with", async () => {
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue(databaseWith(BUNDLED) as never);
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok", db: "connected", schema: "current" });
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  it("stays ready when the database is ahead of the code (migrated, deploy still running)", async () => {
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue(databaseWith([...BUNDLED, "20270101000000_from_the_next_release"]) as never);
    expect((await GET()).status).toBe(200);
  });

  it("fails when a bundled migration is not applied, naming it only in the logs", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue(databaseWith([BUNDLED[0]!]) as never);
    const res = await GET();
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body).toEqual({ status: "unavailable", db: "connected", schema: "behind" });
    expect(JSON.stringify(body)).not.toContain("add_location_closed_on");
    expect(logged.mock.calls.flat().join(" ")).toContain("20261208090000_add_location_closed_on");
  });

  it("fails as behind when the database was never migrated", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue(databaseWith([], false) as never);
    const res = await GET();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: "unavailable", db: "connected", schema: "behind" });
  });

  it("fails when the build recorded no migration list", async () => {
    vi.unstubAllEnvs();
    vi.stubEnv("QM_BUNDLED_MIGRATIONS", undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue(databaseWith(BUNDLED) as never);
    const res = await GET();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: "unavailable", db: "connected", schema: "unknown" });
  });

  it("is ready with an empty list (a build with no migrations yet)", async () => {
    vi.stubEnv("QM_BUNDLED_MIGRATIONS", "");
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue(databaseWith([], false) as never);
    expect((await GET()).status).toBe(200);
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
    const res = await GET();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: "unavailable", db: "unreachable" });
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
