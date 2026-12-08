import type { PrismaClient } from "../../../generated/prisma/client";

/**
 * Has the database had every migration this build was shipped with (QM-106)?
 *
 * - "current": every bundled migration is applied. Migrations the build does not know are ignored:
 *   during a release the database is migrated first, so the old code runs against a newer schema
 *   until the deploy finishes, and that is expected.
 * - "behind": at least one bundled migration is not applied, so queries on the new columns fail.
 *   This is what a build of unreleased code against the production database looks like.
 */
export type SchemaState = "current" | "behind";

export interface SchemaCheck {
  state: SchemaState;
  /** Bundled migrations the database has not finished. For the logs only, never for a response. */
  missing: string[];
}

/** The names the build recorded (bundledMigrations.ts), or undefined when it recorded none at all. */
export function decodeMigrationNames(value: string | undefined): string[] | undefined {
  if (value === undefined) return undefined;
  return value.split(",").filter((name) => name.length > 0);
}

type RawQueryClient = Pick<PrismaClient, "$queryRaw">;

/** Throws when the database cannot be reached; the caller reports that as unreachable. */
export async function checkSchema(prisma: RawQueryClient, bundled: readonly string[]): Promise<SchemaCheck> {
  // Also the reachability check. A database that was never migrated has no migrations table, and
  // selecting from a missing table would look like an unreachable database.
  const [table] = await prisma.$queryRaw<{ present: boolean }[]>`
    SELECT to_regclass('_prisma_migrations') IS NOT NULL AS present`;
  if (bundled.length === 0) return { state: "current", missing: [] };
  if (!table?.present) return { state: "behind", missing: [...bundled] };

  // A failed attempt leaves a row without finished_at; one marked rolled back does not count.
  const rows = await prisma.$queryRaw<{ migration_name: string }[]>`
    SELECT migration_name FROM _prisma_migrations
    WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`;
  const applied = new Set(rows.map((row) => row.migration_name));
  const missing = bundled.filter((name) => !applied.has(name));
  return { state: missing.length === 0 ? "current" : "behind", missing };
}
