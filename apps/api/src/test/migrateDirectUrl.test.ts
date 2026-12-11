import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * QM-174: `prisma migrate deploy` takes a session advisory lock (pg_advisory_lock). Neon's `-pooler`
 * host is PgBouncer in transaction mode, which can run the lock and its unlock on different server
 * connections and so leak the lock, timing out the next migrate (P1002). Every workflow step that
 * migrates a Neon database therefore reads the unpooled URL from the DIRECT_DATABASE_URL secret,
 * after a guard step that refuses an empty value or a `-pooler` host without printing either.
 *
 * These read the workflows' text and run the guard script. A tripwire, not a proof: review still
 * reads every workflow change.
 */
const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const WORKFLOWS_DIR = join(ROOT, ".github/workflows");
const GUARD = ".github/scripts/check-direct-database-url.sh";
const DIRECT = "${{ secrets.DIRECT_DATABASE_URL }}";
// ci.yml migrates the job's own Postgres service container, not Neon: no pooler, no secret.
const LOCAL_SERVICE_URL = "${{ env.TEST_DATABASE_URL }}";

interface Step {
  workflow: string;
  job: string;
  index: number;
  name: string;
  condition: string | null;
  env: Map<string, string>;
  run: string;
  text: string;
}

/** Every step of every job: its name, `if:`, step-level `env:` and `run:` script. */
function workflowSteps(workflow: string, text: string): Step[] {
  const steps: Step[] = [];
  let job: string | null = null;
  let current: string[] | null = null;
  const flush = () => {
    if (!job || !current) return;
    const body = current.join("\n");
    const env = new Map<string, string>();
    const envAt = current.findIndex((line) => /^ {8}env:\s*$/.test(line));
    if (envAt >= 0) {
      for (const line of current.slice(envAt + 1)) {
        const entry = /^ {10}([A-Za-z_][A-Za-z0-9_]*):\s*(.*?)\s*$/.exec(line);
        if (!entry) break;
        env.set(entry[1]!, entry[2]!.replace(/^(["'])(.*)\1$/, "$2"));
      }
    }
    let run = "";
    const runAt = current.findIndex((line) => /^ {6}(?:- | {2})run:/.test(line));
    if (runAt >= 0) {
      const inline = /run:\s*(.*?)\s*$/.exec(current[runAt]!)![1]!;
      if (inline !== "|" && inline !== ">") run = inline;
      else {
        const block: string[] = [];
        for (const line of current.slice(runAt + 1)) {
          if (line.trim() !== "" && line.search(/\S/) <= 8) break;
          block.push(line.trim());
        }
        run = block.join("\n");
      }
    }
    steps.push({
      workflow,
      job,
      index: steps.filter((step) => step.workflow === workflow && step.job === job).length,
      name: /^ {6}- name:\s*(.*?)\s*$/m.exec(body)?.[1] ?? "",
      condition: /^ {6}(?:- | {2})if:\s*(.*?)\s*$/m.exec(body)?.[1] ?? null,
      env,
      run,
      text: body,
    });
    current = null;
  };
  for (const line of text.split("\n")) {
    const header = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (header || /^\S/.test(line)) {
      flush();
      job = header ? header[1]! : null;
      continue;
    }
    if (/^ {6}- /.test(line)) {
      flush();
      current = [line];
    } else if (current && (line.trim() === "" || /^ {8}/.test(line))) current.push(line);
    else flush();
  }
  flush();
  return steps;
}

const WORKFLOWS = readdirSync(WORKFLOWS_DIR)
  .filter((name) => /\.ya?ml$/.test(name))
  .sort()
  .map((name) => ({ name, text: readFileSync(join(WORKFLOWS_DIR, name), "utf8") }));
const STEPS = WORKFLOWS.flatMap(({ name, text }) => workflowSteps(name, text));
const isMigrate = (step: Step) => /\bdb:deploy\b|\bmigrate\s+deploy\b/.test(step.run);
const isGuard = (step: Step) => step.run.includes(GUARD);
const MIGRATES = STEPS.filter(isMigrate);
const NEON_MIGRATES = MIGRATES.filter((step) => step.env.get("DATABASE_URL") !== LOCAL_SERVICE_URL);

/** The pooled URL each job's guard compares the direct one with: its own environment's. */
const POOLED_SECRET: Record<string, string> = {
  dev: "${{ secrets.DEV_DATABASE_URL }}",
  "production-preflight": "${{ secrets.DATABASE_URL }}",
  "production-migrate": "${{ secrets.DATABASE_URL }}",
};

/**
 * Runs the guard script with only these URLs (undefined or null: not set) in its environment. `printed` is what the
 * log shows: the runner consumes `::add-mask::` lines instead of printing them.
 */
function guard(direct: string | undefined, pooled: string | null = POOLED): { status: number | null; printed: string; masks: string[] } {
  const env: NodeJS.ProcessEnv = { NODE_ENV: "test", PATH: process.env.PATH ?? "" };
  if (direct !== undefined) env.DIRECT_DATABASE_URL = direct;
  if (pooled !== null) env.POOLED_DATABASE_URL = pooled;
  const run = spawnSync("bash", ["--noprofile", "--norc", join(ROOT, GUARD)], { env, encoding: "utf8" });
  const lines = `${run.stdout}${run.stderr}`.split("\n");
  return {
    status: run.status,
    printed: lines.filter((line) => !line.startsWith("::add-mask::")).join("\n"),
    masks: lines.filter((line) => line.startsWith("::add-mask::")).map((line) => line.slice("::add-mask::".length)),
  };
}

const POOLED = "postgresql://qm_owner:s3cret@ep-quiet-bird-a1b2c3-pooler.ap-southeast-1.aws.neon.tech/qm_dev?sslmode=require&channel_binding=require";
const DIRECT_URL = "postgresql://qm_owner:s3cret@ep-quiet-bird-a1b2c3.ap-southeast-1.aws.neon.tech/qm_dev?sslmode=require&channel_binding=require";
const SECRET_PARTS = ["qm_owner", "s3cret", "ep-quiet-bird", "neon.tech", "qm_dev", "qm_prod", "ep-loud-cat"];

describe("migrations run over the direct, unpooled connection (QM-174)", () => {
  it("finds the dev and production migrate steps of deploy-migrate.yml", () => {
    expect(NEON_MIGRATES.map((step) => `${step.workflow} ${step.job}`)).toEqual([
      "deploy-migrate.yml dev",
      "deploy-migrate.yml production-migrate",
    ]);
  });

  it("leaves ci.yml migrating its own Postgres service", () => {
    const local = MIGRATES.filter((step) => !NEON_MIGRATES.includes(step));
    expect(local.map((step) => `${step.workflow} ${step.job}`)).toEqual(["ci.yml verify"]);
  });

  it("gives every Neon migrate step DATABASE_URL from secrets.DIRECT_DATABASE_URL", () => {
    for (const step of NEON_MIGRATES) {
      expect(step.env.get("DATABASE_URL"), `${step.workflow} ${step.job}: ${step.name}`).toBe(DIRECT);
    }
  });

  it("uses the direct URL only for the migration: the step runs nothing else", () => {
    for (const step of NEON_MIGRATES) {
      const commands = step.run.split("\n").filter((line) => line !== "" && !line.startsWith("#"));
      expect(commands, `${step.workflow} ${step.job}: ${step.name}`).toEqual(["npm run db:deploy --workspace=@qm/api"]);
      expect([...step.env.keys()], step.name).toEqual(["DATABASE_URL"]);
    }
  });

  it("names DIRECT_DATABASE_URL only in a migrate step or its guard", () => {
    const named = STEPS.filter((step) => /secrets\.DIRECT_DATABASE_URL/.test(step.text));
    expect(named.filter((step) => !isMigrate(step) && !isGuard(step)).map((step) => `${step.workflow} ${step.job}: ${step.name}`)).toEqual([]);
    // And never outside a step (job- or workflow-level env).
    const inSteps = named.reduce((count, step) => count + (step.text.match(/secrets\.DIRECT_DATABASE_URL/g)?.length ?? 0), 0);
    const total = WORKFLOWS.reduce((count, { text }) => count + (text.match(/secrets\.DIRECT_DATABASE_URL/g)?.length ?? 0), 0);
    expect(inSteps).toBe(total);
  });

  it("runs the guard on the same secret before every Neon migrate step, whenever the migration runs", () => {
    for (const step of NEON_MIGRATES) {
      const guards = STEPS.filter((other) => other.workflow === step.workflow && other.job === step.job && isGuard(other));
      expect(guards.length, `${step.job}: one guard`).toBe(1);
      const check = guards[0]!;
      expect(check.index, `${step.job}: guard before migrate`).toBeLessThan(step.index);
      // Skipped only when the migration is skipped too, and never allowed to fail quietly.
      expect(check.condition === null || check.condition === step.condition, step.job).toBe(true);
      expect(check.text, step.job).not.toMatch(/continue-on-error/);
      // Nothing between the guard and the migration may change which database DATABASE_URL names.
      expect(STEPS.filter((other) => other.workflow === step.workflow && other.job === step.job && other.index > check.index && other.index < step.index && /GITHUB_ENV/.test(other.run))).toEqual([]);
    }
  });

  it("gives every guard the direct URL and its own environment's pooled URL, and nothing else", () => {
    const guards = STEPS.filter(isGuard);
    expect(guards.map((step) => `${step.workflow} ${step.job}`)).toEqual([
      "deploy-migrate.yml dev",
      "deploy-migrate.yml production-preflight",
      "deploy-migrate.yml production-migrate",
    ]);
    for (const check of guards) {
      expect(check.run, check.job).toBe(`bash ${GUARD}`);
      expect(Object.fromEntries(check.env), check.job).toEqual({ DIRECT_DATABASE_URL: DIRECT, POOLED_DATABASE_URL: POOLED_SECRET[check.job] });
    }
  });

  describe("the guard script", () => {
    it("exists", () => {
      expect(existsSync(join(ROOT, GUARD))).toBe(true);
    });

    it.each([
      ["a pooler host", POOLED],
      ["a pooler host in capitals, with a port", "postgres://qm_owner:s3cret@EP-QUIET-BIRD-A1B2C3-POOLER.ap-southeast-1.aws.neon.tech:5432/qm_dev"],
      ["an empty value", ""],
      ["whitespace", "  \n"],
      ["no host", "postgresql:///qm_dev?host=ep-quiet-bird-a1b2c3-pooler.neon.tech"],
      ["something that is not a Postgres URL", "ep-quiet-bird-a1b2c3.ap-southeast-1.aws.neon.tech"],
      ["a pooler host in ?host=", `${DIRECT_URL}&host=ep-quiet-bird-a1b2c3-pooler.ap-southeast-1.aws.neon.tech`],
      ["?HOSTADDR=", `${DIRECT_URL}&HOSTADDR=10.0.0.1`],
      ["?pgbouncer=true", `${DIRECT_URL}&pgbouncer=true`],
      ["?dbname=", `${DIRECT_URL}&dbname=qm_prod`],
      ["a percent-encoded host", "postgresql://qm_owner:s3cret@ep-quiet-bird-a1b2c3%2Dpooler.ap-southeast-1.aws.neon.tech/qm_dev"],
      ["no database", "postgresql://qm_owner:s3cret@ep-quiet-bird-a1b2c3.ap-southeast-1.aws.neon.tech"],
      ["another endpoint (production's URL pasted into dev)", "postgresql://qm_owner:s3cret@ep-loud-cat-z9y8x7.ap-southeast-1.aws.neon.tech/qm_dev?sslmode=require"],
      ["the same endpoint, another database", "postgresql://qm_owner:s3cret@ep-quiet-bird-a1b2c3.ap-southeast-1.aws.neon.tech/qm_prod?sslmode=require"],
      ["the same endpoint, another user", "postgresql://qm_other:s3cret@ep-quiet-bird-a1b2c3.ap-southeast-1.aws.neon.tech/qm_dev?sslmode=require"],
      ["another schema than the pooled URL's (public)", `${DIRECT_URL}&schema=qm_other`],
      ["the schema named twice", `${DIRECT_URL}&schema=public&schema=qm_other`],
      ["a trailing newline, which migrate deploy would get", `${DIRECT_URL}\n`],
      ["a leading space", ` ${DIRECT_URL}`],
    ])("fails on %s", (_label, value) => {
      const result = guard(value);
      expect(result.status).not.toBe(0);
      expect(result.printed).toMatch(/::error::/);
      for (const part of SECRET_PARTS) expect(result.printed).not.toContain(part);
    });

    it("fails when the secret is not set at all", () => {
      const result = guard(undefined);
      expect(result.status).not.toBe(0);
      expect(result.printed).toMatch(/::error::/);
    });

    it("fails when the pooled URL to compare with is missing", () => {
      for (const pooled of [null, ""]) {
        const result = guard(DIRECT_URL, pooled);
        expect(result.status).not.toBe(0);
        expect(result.printed).toMatch(/::error::/);
        for (const part of SECRET_PARTS) expect(result.printed).not.toContain(part);
      }
    });

    it("fails when the pooled URL names another database (a dev URL in production-release)", () => {
      const result = guard(DIRECT_URL, "postgresql://qm_owner:s3cret@ep-loud-cat-z9y8x7-pooler.ap-southeast-1.aws.neon.tech/qm_prod?sslmode=require");
      expect(result.status).not.toBe(0);
      for (const part of SECRET_PARTS) expect(result.printed).not.toContain(part);
    });

    it("passes the direct host of the same database, printing no URL, host, user or database", () => {
      const result = guard(DIRECT_URL);
      expect(result.status).toBe(0);
      expect(result.printed.trim()).not.toBe("");
      for (const part of SECRET_PARTS) expect(result.printed).not.toContain(part);
    });

    it("masks the host, user and database for the rest of the job, since Prisma prints them", () => {
      expect(guard(DIRECT_URL).masks).toEqual(
        expect.arrayContaining(["ep-quiet-bird-a1b2c3.ap-southeast-1.aws.neon.tech", "ep-quiet-bird-a1b2c3-pooler.ap-southeast-1.aws.neon.tech", "qm_owner", "qm_dev"]),
      );
    });

    it("compares the schema option, defaulting to public on both sides", () => {
      // Absent in both: public = public.
      expect(guard(DIRECT_URL).status).toBe(0);
      // Explicit public against absent.
      expect(guard(`${DIRECT_URL}&schema=public`).status).toBe(0);
      // The same named schema on both.
      expect(guard(`${DIRECT_URL}&schema=qm`, `${POOLED}&schema=qm`).status).toBe(0);
      // The pooled URL names one, the direct URL another or none.
      for (const direct of [DIRECT_URL, `${DIRECT_URL}&schema=qm_other`]) {
        const result = guard(direct, `${POOLED}&schema=qm`);
        expect(result.status).not.toBe(0);
        for (const part of SECRET_PARTS) expect(result.printed).not.toContain(part);
      }
    });

    it("passes Neon's current host shape (a c-N cell label in the host)", () => {
      const result = guard(
        "postgresql://neondb_owner:s3cret@ep-xxx-yyy-123456.c-5.ap-southeast-1.aws.neon.tech/qm_dev?sslmode=require&channel_binding=require",
        "postgresql://neondb_owner:s3cret@ep-xxx-yyy-123456-pooler.c-5.ap-southeast-1.aws.neon.tech/qm_dev?sslmode=require&channel_binding=require",
      );
      expect(result.status).toBe(0);
    });

    it("tolerates surrounding whitespace in the pooled URL, which is only compared", () => {
      expect(guard(DIRECT_URL, `${POOLED}\n`).status).toBe(0);
    });

    it("checks the host, not the password", () => {
      const result = guard(
        "postgresql://qm_owner:has-pooler-in-it@ep-quiet-bird-a1b2c3.ap-southeast-1.aws.neon.tech/qm_dev",
        "postgresql://qm_owner:has-pooler-in-it@ep-quiet-bird-a1b2c3-pooler.ap-southeast-1.aws.neon.tech/qm_dev",
      );
      expect(result.status).toBe(0);
    });
  });
});
