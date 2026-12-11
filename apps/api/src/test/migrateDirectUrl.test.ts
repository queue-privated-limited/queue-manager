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

/** Runs the guard script with only this DIRECT_DATABASE_URL (or none) in its environment. */
function guard(value: string | undefined): { status: number | null; output: string } {
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH ?? "" };
  if (value !== undefined) env.DIRECT_DATABASE_URL = value;
  const run = spawnSync("bash", ["--noprofile", "--norc", join(ROOT, GUARD)], { env, encoding: "utf8" });
  return { status: run.status, output: `${run.stdout}${run.stderr}` };
}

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
      expect(check.env.get("DIRECT_DATABASE_URL"), step.job).toBe(DIRECT);
      expect(check.run, step.job).toBe(`bash ${GUARD}`);
      // Skipped only when the migration is skipped too, and never allowed to fail quietly.
      expect(check.condition === null || check.condition === step.condition, step.job).toBe(true);
      expect(check.text, step.job).not.toMatch(/continue-on-error/);
      // Nothing between the guard and the migration may change which database DATABASE_URL names.
      expect(STEPS.filter((other) => other.workflow === step.workflow && other.job === step.job && other.index > check.index && other.index < step.index && /GITHUB_ENV/.test(other.run))).toEqual([]);
    }
  });

  describe("the guard script", () => {
    it("exists", () => {
      expect(existsSync(join(ROOT, GUARD))).toBe(true);
    });

    const POOLED = "postgresql://qm_owner:s3cret-pooler@ep-quiet-bird-a1b2c3-pooler.ap-southeast-1.aws.neon.tech/qm_dev?sslmode=require";
    const DIRECT_URL = "postgresql://qm_owner:s3cret@ep-quiet-bird-a1b2c3.ap-southeast-1.aws.neon.tech/qm_dev?sslmode=require";
    const SECRET_PARTS = ["qm_owner", "s3cret", "ep-quiet-bird", "neon.tech", "qm_dev"];

    it.each([
      ["a pooler host", POOLED],
      ["a pooler host in capitals, with a port", "postgres://u:p@EP-QUIET-BIRD-A1B2C3-POOLER.ap-southeast-1.aws.neon.tech:5432/qm_dev"],
      ["an empty value", ""],
      ["whitespace", "  \n"],
      ["no host", "postgresql:///qm_dev?host=ep-quiet-bird-a1b2c3-pooler.neon.tech"],
      ["something that is not a Postgres URL", "ep-quiet-bird-a1b2c3.ap-southeast-1.aws.neon.tech"],
    ])("fails on %s", (_label, value) => {
      const result = guard(value);
      expect(result.status).not.toBe(0);
      expect(result.output).toMatch(/::error::/);
      for (const part of SECRET_PARTS) expect(result.output).not.toContain(part);
    });

    it("fails when the secret is not set at all", () => {
      const result = guard(undefined);
      expect(result.status).not.toBe(0);
      expect(result.output).toMatch(/::error::/);
    });

    it("passes a direct host, printing neither the URL nor the host", () => {
      const result = guard(DIRECT_URL);
      expect(result.status).toBe(0);
      expect(result.output.trim()).not.toBe("");
      for (const part of SECRET_PARTS) expect(result.output).not.toContain(part);
    });

    it("checks the host, not the password", () => {
      const result = guard("postgresql://u:has-pooler-in-it@ep-quiet-bird-a1b2c3.neon.tech/qm_dev");
      expect(result.status).toBe(0);
    });
  });
});
