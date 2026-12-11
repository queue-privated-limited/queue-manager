import { describe, expect, it } from "vitest";
import { maskCommands } from "./maskDatabaseUrl";

describe("masking the dev database URL's parts (QM-142)", () => {
  it("masks the URL, host, user, password and database name", () => {
    expect(maskCommands("postgresql://neondb_owner:s3cr%2Ft@ep-dev-1.aws.neon.tech/qm_dev?sslmode=require")).toEqual([
      "::add-mask::postgresql://neondb_owner:s3cr%2Ft@ep-dev-1.aws.neon.tech/qm_dev?sslmode=require",
      "::add-mask::ep-dev-1.aws.neon.tech",
      "::add-mask::neondb_owner",
      "::add-mask::s3cr/t",
      "::add-mask::qm_dev",
    ]);
  });

  it("prints nothing without a URL, and never a value with a line break", () => {
    expect(maskCommands(undefined)).toEqual([]);
    expect(maskCommands("postgresql://u:p%0Aq@h/db").some((line) => line.includes("\n"))).toBe(false);
  });
});
