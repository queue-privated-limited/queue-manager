import { readdirSync } from "node:fs";

/**
 * Build time only (QM-106): the migrations a build ships with, so the running API can tell whether
 * its database has had all of them (schemaReadiness.ts reads the list back).
 *
 * The standalone server does not contain `prisma/migrations`, so `next.config.ts` reads the folder
 * while building and Next.js writes the names into the server bundle as this variable. Nothing the
 * server runs imports this file: it reads the file system.
 */
export const BUNDLED_MIGRATIONS_ENV = "QM_BUNDLED_MIGRATIONS";

/**
 * Build time: every folder in `dir`, oldest first. Prisma treats each folder there as a migration,
 * whatever its name, so none is skipped: a skipped one would never be checked. Throws when `dir`
 * is missing, and for a name with a comma, which separates the names in the recorded list.
 */
export function readMigrationNames(dir: string): string[] {
  const names = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  const unusable = names.find((name) => name.includes(","));
  if (unusable) throw new Error(`Migration folder "${unusable}" has a comma in its name, which the recorded list cannot hold`);
  return names;
}

export function encodeMigrationNames(names: readonly string[]): string {
  return names.join(",");
}
