import { describe, expect, it, vi } from "vitest";
import { describeDatabase, main, parseArgs } from "./review-clinics";

// QM-81: the founder's review script refuses before it connects when anything is off.
const SECRET_URL = "postgresql://founder:s3cr3t-pass@db.example.com:5432/qm_prod?sslmode=require";

function io(env: Record<string, string | undefined>) {
  const lines: string[] = [];
  const connect = vi.fn(() => {
    throw new Error("must not connect");
  });
  return {
    lines,
    connect,
    io: {
      env,
      out: (line: string) => lines.push(line),
      err: (line: string) => lines.push(line),
      ask: vi.fn(async () => ""),
      connect,
    },
  };
}

describe("review-clinics safety (QM-81)", () => {
  it("refuses without an explicit DATABASE_URL, and never falls back to one", async () => {
    for (const env of [{}, { DATABASE_URL: "" }, { DATABASE_URL: "   " }]) {
      const run = io(env);
      expect(await main(["list"], run.io)).toBe(2);
      expect(run.lines.join("\n")).toMatch(/DATABASE_URL is not set/);
      expect(run.connect).not.toHaveBeenCalled();
    }
  });

  it("refuses under CI", async () => {
    for (const ci of [{ CI: "true" }, { GITHUB_ACTIONS: "true" }]) {
      const run = io({ DATABASE_URL: SECRET_URL, ...ci });
      expect(await main(["approve", "org_1", "--apply"], run.io)).toBe(2);
      expect(run.lines.join("\n")).toMatch(/CI/);
      expect(run.connect).not.toHaveBeenCalled();
    }
  });

  it("names the host and database, never the URL or its password", () => {
    expect(describeDatabase({ DATABASE_URL: SECRET_URL })).toEqual({ host: "db.example.com", name: "qm_prod" });
    const refusal = describeDatabase({ DATABASE_URL: "mysql://founder:s3cr3t-pass@db.example.com/x" });
    expect(refusal).toEqual(expect.any(String));
    expect(String(refusal)).not.toContain("s3cr3t");
  });

  it("checks the command line before anything else", () => {
    const now = new Date("2026-12-11T10:00:00.000Z");
    expect(parseArgs(["list"], now)).toEqual({ command: "list", status: "PENDING", since: new Date("2026-12-04T10:00:00.000Z") });
    expect(parseArgs(["list", "--status=ALL", "--since=2026-12-01"], now)).toEqual({
      command: "list",
      status: "ALL",
      since: new Date("2026-12-01T00:00:00.000Z"),
    });
    expect(parseArgs(["list", "--since=last week"])).toMatch(/YYYY-MM-DD/);
    expect(parseArgs(["list", "--since=2026-13-45"])).toMatch(/YYYY-MM-DD/);
    expect(parseArgs(["approve", "org_1"])).toEqual({ command: "approve", orgId: "org_1", apply: false, reasonCode: null, note: null });
    expect(parseArgs(["reject", "org_1", "--reason=IMPERSONATION", "--note=Use your own name.", "--apply"])).toEqual({
      command: "reject",
      orgId: "org_1",
      apply: true,
      reasonCode: "IMPERSONATION",
      note: "Use your own name.",
    });
    expect(parseArgs(["reject", "org_1"])).toMatch(/--reason/);
    expect(parseArgs(["suspend", "org_1", "--reason=MADE_UP"])).toMatch(/--reason/);
    expect(parseArgs(["approve", "org_1", "--reason=OTHER"])).toMatch(/approve takes no/);
    expect(parseArgs(["reject", "org_1", "--reason=OTHER", `--note=${"x".repeat(501)}`])).toMatch(/500/);
    expect(parseArgs(["approve"])).toMatch(/exactly one/);
    expect(parseArgs(["approve", "org_1", "--yes"])).toMatch(/Unknown option/);
    expect(parseArgs(["delete", "org_1"])).toBe("Unknown command");
    expect(parseArgs(["approve", "org_1", "--apply=no"])).toMatch(/no value/);
  });
});
