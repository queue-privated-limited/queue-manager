import { fileURLToPath } from "node:url";
import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../../../../../generated/prisma/client";
import { encodeMigrationNames, readMigrationNames } from "@/lib/health/bundledMigrations";
import { checkSchema } from "@/lib/health/schemaReadiness";
import * as prismaModule from "@/lib/prisma";
import { testDatabaseUrl } from "@/test/testDatabase";
import { GET } from "./route";

/**
 * QM-106: readiness against a real, migrated Postgres. What Prisma writes to `_prisma_migrations`
 * and how the raw queries read it can't be shown with a mocked client. Runs when TEST_DATABASE_URL
 * names a migrated database whose name contains "test" (CI sets it). Read-only: it adds no rows.
 */
const url = testDatabaseUrl();

// In CI a missing database is a broken pipeline, not a reason to pass without running.
it.runIf(!url && process.env.CI)("needs TEST_DATABASE_URL in CI", () => {
  expect.fail("TEST_DATABASE_URL is not set, so the readiness database tests did not run");
});

describe.skipIf(!url)("GET /api/v1/health/ready against Postgres (QM-106)", () => {
  // The same folder next.config.ts records at build time.
  const shipped = readMigrationNames(fileURLToPath(new URL("../../../../../../prisma/migrations", import.meta.url)));
  let db: PrismaClient;

  beforeAll(() => {
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
  });

  afterAll(async () => {
    await db?.$disconnect();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  const ready = (bundled: string[]) => {
    vi.stubEnv("QM_BUNDLED_MIGRATIONS", encodeMigrationNames(bundled));
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue(db);
    return GET();
  };

  it("is ready when the database has every migration in the repository", async () => {
    expect(await checkSchema(db, shipped)).toEqual({ state: "current", missing: [] });
    const res = await ready(shipped);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok", db: "connected", schema: "current" });
  });

  it("fails when the build ships a migration the database has not had", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const unreleased = "20991231235959_qm106_not_applied";
    expect(await checkSchema(db, [...shipped, unreleased])).toEqual({ state: "behind", missing: [unreleased] });
    const res = await ready([...shipped, unreleased]);
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body).toEqual({ status: "unavailable", db: "connected", schema: "behind" });
    expect(JSON.stringify(body)).not.toContain(unreleased);
    expect(logged.mock.calls.flat().join(" ")).toContain(unreleased);
  });

  it("stays ready when the database is ahead of the build (an older build after a migration)", async () => {
    const res = await ready(shipped.slice(0, -1));
    expect(res.status).toBe(200);
  });

  it("does not count a migration that failed or was rolled back", async () => {
    // Inside a transaction that is rolled back, so the migrations table is left as it was.
    const failed = "20991231235958_qm106_failed";
    const rolledBack = "20991231235957_qm106_rolled_back";
    const undo = new Error("undo");
    await expect(
      db.$transaction(async (tx) => {
        await tx.$executeRaw`
          INSERT INTO _prisma_migrations (id, checksum, migration_name, started_at, finished_at, rolled_back_at)
          VALUES (${`${failed}-id`}, 'x', ${failed}, now(), NULL, NULL),
                 (${`${rolledBack}-id`}, 'x', ${rolledBack}, now(), now(), now())`;
        const check = await checkSchema(tx, [...shipped, failed, rolledBack]);
        expect(check).toEqual({ state: "behind", missing: [failed, rolledBack] });
        throw undo;
      }),
    ).rejects.toBe(undo);
    expect(await checkSchema(db, shipped)).toEqual({ state: "current", missing: [] });
  });
});
