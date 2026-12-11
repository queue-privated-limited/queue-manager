import { describe, expect, it } from "vitest";
import { QuietProcessError, runQuiet } from "./devHelpers";

describe("dev helper processes (QM-142, security review M2)", () => {
  it("returns stdout on success", async () => {
    expect(await runQuiet("echo", process.execPath, ["-e", "console.log('tok_123')"], process.env)).toBe("tok_123\n");
  });

  it("reports a failure by name and exit code, never with what the process printed", async () => {
    const leak = "postgresql://user:s3cr3t@ep-dev-host.neon.tech/db";
    const failing = runQuiet("helper", process.execPath, ["-e", `console.log(${JSON.stringify(leak)}); console.error("ep-dev-host"); process.exit(3)`], process.env);
    const error = await failing.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(QuietProcessError);
    expect(String((error as Error).message)).toBe("helper failed (exit 3); its output is not shown, as it may name the database.");
    expect(JSON.stringify(error, Object.getOwnPropertyNames(error))).not.toMatch(/s3cr3t|ep-dev-host/);
  });
});
