import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { encodeMigrationNames, readMigrationNames } from "./bundledMigrations";
import { decodeMigrationNames } from "./schemaReadiness";

// QM-106: the build records its migrations so /health/ready can compare them with the database.
describe("bundled migration list", () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it("lists every folder oldest first, hand-named ones too, and ignores plain files", () => {
    dir = mkdtempSync(path.join(tmpdir(), "qm106-migrations-"));
    for (const name of ["20261208090000_add-location.closed", "20261204121642_init"]) mkdirSync(path.join(dir, name));
    writeFileSync(path.join(dir, "migration_lock.toml"), 'provider = "postgresql"\n');
    expect(readMigrationNames(dir)).toEqual(["20261204121642_init", "20261208090000_add-location.closed"]);
  });

  it("refuses a folder name the recorded list cannot hold", () => {
    dir = mkdtempSync(path.join(tmpdir(), "qm106-migrations-"));
    mkdirSync(path.join(dir, "20261204121642_a,b"));
    expect(() => readMigrationNames(dir!)).toThrow(/comma/);
  });

  it("throws when the folder is missing, so a build cannot ship an empty list by accident", () => {
    expect(() => readMigrationNames(path.join(tmpdir(), "qm106-no-such-folder"))).toThrow();
  });

  it("reads the repository's own migrations, the path next.config.ts uses", () => {
    const names = readMigrationNames(fileURLToPath(new URL("../../../prisma/migrations", import.meta.url)));
    expect(names[0]).toBe("20261204121642_init");
    expect(names.length).toBeGreaterThanOrEqual(7);
    expect(decodeMigrationNames(encodeMigrationNames(names))).toEqual(names);
  });

  it("tells a build with no list from a build with an empty one", () => {
    expect(decodeMigrationNames(undefined)).toBeUndefined();
    expect(decodeMigrationNames("")).toEqual([]);
    expect(decodeMigrationNames(encodeMigrationNames([]))).toEqual([]);
  });
});
