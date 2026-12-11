import { describe, expect, it, vi } from "vitest";
import { databaseFingerprint, describeDatabase, main, parseArgs } from "./review-clinics";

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
    expect(describeDatabase({ DATABASE_URL: SECRET_URL })).toEqual({ host: "db.example.com", name: "qm_prod", devWorkflow: false, auditBy: "review-clinics" });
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
    expect(parseArgs(["approve", "org_1"])).toEqual({ command: "approve", orgId: "org_1", apply: false, reasonCode: null, note: null, confirm: null });
    expect(parseArgs(["reject", "org_1", "--reason=IMPERSONATION", "--note=Use your own name.", "--apply"])).toEqual({
      command: "reject",
      orgId: "org_1",
      apply: true,
      reasonCode: "IMPERSONATION",
      note: "Use your own name.",
      confirm: null,
    });
    expect(parseArgs(["approve", "org_1", "--apply", "--confirm=org_1"])).toMatchObject({ apply: true, confirm: "org_1" });
    expect(parseArgs(["approve", "org_1", "--confirm"])).toMatch(/--confirm needs/);
    expect(parseArgs(["list", "--confirm=org_1"])).toMatch(/Unknown option/);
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

// QM-132: the one exception to "refuses under CI", for the dev-only review workflow.
describe("review-clinics in the dev workflow (QM-132)", () => {
  const DEV_SHA = databaseFingerprint("ep-dev-123.ap-southeast-1.aws.neon.tech", "qm_dev");
  const DEV_URL = "postgresql://qa:s3cr3t-pass@ep-dev-123.ap-southeast-1.aws.neon.tech/qm_dev?sslmode=require";
  const devEnv = (overrides: Record<string, string | undefined> = {}) => ({
    CI: "true",
    GITHUB_ACTIONS: "true",
    REVIEW_TARGET: "dev",
    GITHUB_WORKFLOW_REF: "queue-privated-limited/queue-manager/.github/workflows/dev-review-clinics.yml@refs/heads/main",
    REVIEW_DEV_DATABASE_SHA256: DEV_SHA,
    DATABASE_URL: DEV_URL,
    ...overrides,
  });

  it("runs under GitHub Actions only with REVIEW_TARGET=dev and the dev database's host and name", () => {
    // What the owner gets from: printf '%s' 'ep-dev-123.ap-southeast-1.aws.neon.tech/qm_dev' | shasum -a 256
    expect(DEV_SHA).toBe("0e8bd7a034bfe29bc3aabddc2ac8cd9c2f9014d30668caf733862e7480ed1142");
    expect(describeDatabase(devEnv())).toEqual({ host: "ep-dev-123.ap-southeast-1.aws.neon.tech", name: "qm_dev", devWorkflow: true, auditBy: "dev-workflow" });
    // Node keeps a postgresql: URL's host case as typed; databaseFingerprint lowercases the host, so
    // an upper-case host still matches. The variable's hash may be upper case too.
    expect(describeDatabase(devEnv({ DATABASE_URL: DEV_URL.replace("ep-dev-123", "EP-DEV-123") }))).toMatchObject({ devWorkflow: true });
    expect(describeDatabase(devEnv({ REVIEW_DEV_DATABASE_SHA256: ` ${DEV_SHA.toUpperCase()}\n` }))).toMatchObject({ devWorkflow: true });
    // TLS and other parameters that can't move the connection are allowed.
    expect(describeDatabase(devEnv({ DATABASE_URL: `${DEV_URL}&channel_binding=require&connect_timeout=10&schema=public` }))).toMatchObject({
      devWorkflow: true,
    });
  });

  // Security review of QM-132 (L1): pg lets query parameters override the URL's host and database.
  it("refuses a dev URL whose query could move the connection, even though its host and path are dev's", () => {
    for (const query of [
      "host=ep-prod-999.ap-southeast-1.aws.neon.tech",
      "hostaddr=10.0.0.9",
      "database=qm_prod",
      "dbname=qm_prod",
      "port=6543",
      "user=founder",
      "service=prod",
      "options=-csearch_path%3Dother",
      "sslrootcert=%2Fetc%2Fother",
    ]) {
      const result = describeDatabase(devEnv({ DATABASE_URL: `${DEV_URL}&${query}` }));
      expect(result).toMatch(/may carry only these query parameters/);
      expect(String(result)).not.toContain("s3cr3t");
      expect(String(result)).not.toContain("ep-prod-999");
    }
  });

  it("hashes the host and database pg would really connect to", () => {
    // Outside the dev workflow such a query isn't refused, and the script reports where pg goes.
    const moved = describeDatabase({ DATABASE_URL: `${DEV_URL}&host=ep-prod-999.example` });
    expect(moved).toEqual({ host: "ep-prod-999.example", name: "qm_dev", devWorkflow: false, auditBy: "review-clinics" });
  });

  it("prints only the dev fingerprint of DATABASE_URL for the owner, and never connects", async () => {
    const run = io({ DATABASE_URL: DEV_URL });
    expect(await main(["fingerprint"], run.io)).toBe(0);
    expect(run.lines).toEqual([DEV_SHA]);
    expect(run.connect).not.toHaveBeenCalled();
    const refused = io({ DATABASE_URL: `${DEV_URL}&host=elsewhere` });
    expect(await main(["fingerprint"], refused.io)).toBe(2);
    expect(refused.lines.join("\n")).not.toContain("s3cr3t");
    expect(parseArgs(["fingerprint", "x"])).toMatch(/no arguments/);
  });

  it("still refuses under CI for anything else, without naming the database it was given", () => {
    const PROD_URL = "postgresql://founder:s3cr3t-pass@ep-prod-999.ap-southeast-1.aws.neon.tech/qm_dev";
    const refused = [
      devEnv({ REVIEW_TARGET: undefined }),
      devEnv({ REVIEW_TARGET: "production" }),
      devEnv({ REVIEW_TARGET: "DEV" }),
      // Another host with the dev database's name: dev and production may share a Neon project.
      devEnv({ DATABASE_URL: PROD_URL }),
      devEnv({ DATABASE_URL: DEV_URL.replace("/qm_dev", "/qm_prod") }),
      devEnv({ REVIEW_DEV_DATABASE_SHA256: undefined }),
      devEnv({ REVIEW_DEV_DATABASE_SHA256: "" }),
      devEnv({ REVIEW_DEV_DATABASE_SHA256: "ep-dev-123.ap-southeast-1.aws.neon.tech/qm_dev" }),
      devEnv({ REVIEW_DEV_DATABASE_SHA256: undefined, DATABASE_URL: PROD_URL }),
      // CI without GitHub Actions is not the workflow.
      devEnv({ GITHUB_ACTIONS: undefined }),
      // A subdomain or suffix trick is not the dev host.
      devEnv({ DATABASE_URL: DEV_URL.replace("ep-dev-123.ap-southeast-1.aws.neon.tech", "ep-dev-123.ap-southeast-1.aws.neon.tech.evil.example") }),
    ];
    for (const env of refused) {
      const result = describeDatabase(env);
      expect(result).toEqual(expect.any(String));
      expect(String(result)).not.toContain("s3cr3t");
      expect(String(result)).not.toContain("ep-prod-999");
    }
  });

  // QM-142 security review (M3): the dev path is for two workflows, from main, each with its own audit `by`.
  it("runs the dev path only in dev-review-clinics.yml or e2e-dev.yml on main, and audits which", () => {
    const e2e = describeDatabase(devEnv({ GITHUB_WORKFLOW_REF: "queue-privated-limited/queue-manager/.github/workflows/e2e-dev.yml@refs/heads/main" }));
    expect(e2e).toMatchObject({ devWorkflow: true, auditBy: "e2e-workflow" });
    for (const ref of [
      undefined,
      "",
      "queue-privated-limited/queue-manager/.github/workflows/ci.yml@refs/heads/main",
      "queue-privated-limited/queue-manager/.github/workflows/dev-review-clinics.yml@refs/heads/feature",
      "queue-privated-limited/queue-manager/.github/workflows/e2e-dev.yml@refs/tags/v1.0.0",
      "queue-privated-limited/queue-manager/.github/workflows/e2e-dev.yml@refs/heads/main-not",
      "queue-privated-limited/queue-manager/.github/workflows/x/e2e-dev.yml@refs/heads/main",
    ]) {
      expect(describeDatabase(devEnv({ GITHUB_WORKFLOW_REF: ref })), String(ref)).toMatch(/dev-review-clinics\.yml or e2e-dev\.yml/);
    }
  });

  it("refuses REVIEW_TARGET outside GitHub Actions, so the exception can't be switched on by hand", () => {
    const result = describeDatabase(devEnv({ CI: undefined, GITHUB_ACTIONS: undefined }));
    expect(result).toMatch(/REVIEW_TARGET/);
  });

  it("refuses --confirm outside the dev workflow: the founder types the clinic back", async () => {
    const run = io({ DATABASE_URL: SECRET_URL });
    expect(await main(["approve", "org_1", "--apply", "--confirm=org_1"], run.io)).toBe(2);
    expect(run.lines.join("\n")).toMatch(/--confirm/);
    expect(run.connect).not.toHaveBeenCalled();
  });

  it("in the dev workflow, --apply needs --confirm with the same clinic id, checked before connecting", async () => {
    for (const argv of [
      ["approve", "org_1", "--apply"],
      ["approve", "org_1", "--apply", "--confirm=org_2"],
      ["suspend", "org_1", "--reason=OTHER", "--apply", "--confirm=Some Clinic"],
    ]) {
      const run = io(devEnv());
      expect(await main(argv, run.io)).toBe(2);
      expect(run.lines.join("\n")).toMatch(/--confirm/);
      expect(run.connect).not.toHaveBeenCalled();
      expect(run.io.ask).not.toHaveBeenCalled();
    }
  });

  it("prints neither the database's host nor its name, nor the URL", async () => {
    const run = io(devEnv());
    // The test's connect throws once the checks pass: the line before it is what the log shows.
    await expect(main(["list"], run.io)).rejects.toThrow("must not connect");
    // GitHub masks the host from here on, in case anything else prints it; the ::add-mask:: line
    // itself isn't shown.
    expect(run.lines).toEqual(["::add-mask::ep-dev-123.ap-southeast-1.aws.neon.tech", "Database: the dev database (fingerprint matched)"]);
  });
});
