import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * QM-134: every secret a workflow names belongs to one GitHub environment (or, for the few listed
 * below, to the repository), and may be named only inside a job that declares that environment.
 *
 * GitHub gives an environment's secrets only to jobs that name the environment, and only from the
 * branches or tags the environment allows. A repository secret goes to any job of any workflow on
 * any branch that names it. Environment secrets override repository secrets of the same name, so
 * once every job that reads a secret names its environment, the repository copy can be deleted
 * (Production-Deployment.md, "Where each secret lives").
 *
 * These read the workflows' text: a new secret, or one named outside its environment, fails here
 * before review. A tripwire, not a proof: GitHub enforces the environments, and review still reads
 * every workflow change.
 */
const SECRET_ENVIRONMENT: Record<string, string | readonly string[]> = {
  // Tag runs of deploy-migrate.yml: preflight, migrate, deploy. Version tags only, no reviewer.
  DATABASE_URL: "production-release",
  SEED_DEMO_PASSWORD: "production-release",
  RENDER_DEPLOY_HOOK_URL: "production-release",
  RENDER_WEB_DEPLOY_HOOK_URL: "production-release",
  // The two key jobs only. Version tags only, required reviewer.
  PRODUCTION_BRANCH_DEPLOY_KEY: "production",
  // Nightly backup. main only, no reviewer.
  BACKUP_DATABASE_URL: "production-backup",
  BACKUP_S3_ACCESS_KEY_ID: "production-backup",
  BACKUP_S3_SECRET_ACCESS_KEY: "production-backup",
  BACKUP_AGE_RECIPIENT: "production-backup",
  BACKUP_HEARTBEAT_URL: "production-backup",
  // deploy-migrate.yml's dev job, dev-review-clinics.yml and e2e-dev.yml (QM-142). main only, no reviewer.
  DEV_DATABASE_URL: "dev",
  DEV_SEED_DEMO_PASSWORD: "dev",
  RENDER_DEV_DEPLOY_HOOK_URL: "dev",
  // QM-139: the Expo robot tokens. The production one (Release Manager) builds the preview and
  // production profiles and publishes to the preview and production channels, from version tags
  // only. The dev one (Developer) builds dev and publishes to dev, from main only.
  EXPO_PRODUCTION_TOKEN: "production-release",
  EXPO_DEV_TOKEN: "dev",
  // QM-174: each environment's own database over Neon's direct (unpooled) host, for `prisma migrate
  // deploy` only. The same name in both: GitHub gives a job the copy of the environment it names.
  DIRECT_DATABASE_URL: ["dev", "production-release"],
};

/** The environments a secret may be named in. */
function environmentsOf(secret: string): readonly string[] {
  const environments = SECRET_ENVIRONMENT[secret];
  return environments === undefined ? [] : typeof environments === "string" ? [environments] : environments;
}

/** Secrets that stay repository secrets, and why. */
const REPOSITORY_SECRETS = new Set([
  // The workflow's own token, issued per run; not a stored secret.
  "GITHUB_TOKEN",
]);

const WORKFLOWS_DIR = fileURLToPath(new URL("../../../../.github/workflows/", import.meta.url));
const WORKFLOWS = readdirSync(WORKFLOWS_DIR)
  .filter((name) => /\.ya?ml$/.test(name))
  .sort()
  .map((name) => ({ name, text: readFileSync(`${WORKFLOWS_DIR}${name}`, "utf8") }));

interface SecretUse {
  workflow: string;
  /** The job's id, or null for a secret named outside `jobs:` (workflow-level env, triggers). */
  job: string | null;
  /** The job's `environment:` (its `name:` in the long form), or null when it declares none. */
  environment: string | null;
  secret: string;
}

/**
 * Every `secrets.NAME` in a workflow, with the job it is in and that job's environment. Comments
 * count too: GitHub replaces `${{ secrets.X }}` in a run script before the shell starts, even on a
 * `#` line. Anything the parser can't read fails closed: the job is unknown or has no environment.
 */
function secretUses(workflow: string, text: string): { uses: SecretUse[]; unrecognised: string[] } {
  const uses: SecretUse[] = [];
  // Lines the parser can't place: under `jobs:` but not a job id, or a job whose keys are not
  // exactly four spaces in (YAML would then read a deeper `environment:` as some other key's child).
  const unrecognised: string[] = [];
  const lines = text.split("\n");
  // First pass: each job's line range and environment.
  const jobsLine = lines.findIndex((line) => /^jobs:\s*$/.test(line));
  const jobAt: (string | null)[] = lines.map(() => null);
  const environments = new Map<string, string>();
  if (jobsLine >= 0) {
    let job: string | null = null;
    let keyIndentChecked = false;
    for (let i = jobsLine + 1; i < lines.length; i++) {
      const line = lines[i]!;
      if (line.startsWith("#")) continue;
      if (/^\S/.test(line)) break;
      const header = /^ {2}(["']?)([A-Za-z0-9_-]+)\1:\s*(#.*)?$/.exec(line);
      if (header) {
        job = header[2]!;
        keyIndentChecked = false;
      } else if (/^ {2}[^\s#]/.test(line) || /^ ?\S/.test(line)) unrecognised.push(`${workflow}:${i + 1}: ${line}`);
      jobAt[i] = job;
      if (!job || header) continue;
      // The job's first key sets its keys' indent: it must be four spaces, so the regexes below see
      // the job's own keys and nothing nested.
      if (!keyIndentChecked && /\S/.test(line) && !/^\s*#/.test(line)) {
        keyIndentChecked = true;
        if (!/^ {4}\S/.test(line)) unrecognised.push(`${workflow}:${i + 1}: ${line}`);
      }
      const short = /^ {4}environment:\s*(\S.*?)\s*$/.exec(line);
      if (short) environments.set(job, short[1]!.replace(/^(["'])(.*)\1$/, "$2"));
      if (/^ {4}environment:\s*$/.test(line)) {
        const name = /^ {6}name:\s*(\S.*?)\s*$/.exec(lines[i + 1] ?? "");
        if (name) environments.set(job, name[1]!.replace(/^(["'])(.*)\1$/, "$2"));
      }
    }
  }
  lines.forEach((line, i) => {
    for (const match of line.matchAll(/secrets\.([A-Za-z_][A-Za-z0-9_]*)/g)) {
      const job = jobAt[i] ?? null;
      uses.push({ workflow, job, environment: job ? (environments.get(job) ?? null) : null, secret: match[1]! });
    }
  });
  return { uses, unrecognised };
}

const PARSED = WORKFLOWS.map(({ name, text }) => secretUses(name, text));
const USES = PARSED.flatMap((parsed) => parsed.uses);
const UNRECOGNISED = PARSED.flatMap((parsed) => parsed.unrecognised);

describe("workflow secrets are scoped to their environments (QM-134)", () => {
  it("finds the secrets the release, backup and dev jobs use", () => {
    const named = new Set(USES.map((use) => use.secret));
    for (const secret of ["DATABASE_URL", "PRODUCTION_BRANCH_DEPLOY_KEY", "BACKUP_DATABASE_URL", "DEV_DATABASE_URL"]) {
      expect(named).toContain(secret);
    }
  });

  it("names every secret inside a job, never at workflow level", () => {
    expect(USES.filter((use) => use.job === null)).toEqual([]);
  });

  it("knows every secret a workflow names: environment or repository, decided on purpose", () => {
    const unknown = USES.filter(
      (use) => !(use.secret in SECRET_ENVIRONMENT) && !REPOSITORY_SECRETS.has(use.secret),
    );
    expect(unknown).toEqual([]);
  });

  it("names each environment secret only in a job that declares its environment", () => {
    const misplaced = USES.filter((use) => use.secret in SECRET_ENVIRONMENT && !environmentsOf(use.secret).includes(use.environment ?? "")).map(
      (use) => `${use.workflow} job ${use.job ?? "-"} (environment: ${use.environment ?? "none"}) names ${use.secret}, which belongs to ${environmentsOf(use.secret).join(" or ")}`,
    );
    expect(misplaced).toEqual([]);
  });

  it("names no repository EXPO_TOKEN, which any workflow on any branch could read (QM-139)", () => {
    // The repository copy was deleted once both environment tokens had published (QM-139).
    expect(USES.filter((use) => use.secret === "EXPO_TOKEN").map((use) => `${use.workflow} job ${use.job ?? "-"}`)).toEqual([]);
  });

  it("names at most one secret per expression, so no secret falls back to another", () => {
    // `${{ secrets.A || secrets.B }}` would hand a job B too, wherever B lives.
    const several: string[] = [];
    for (const { name, text } of WORKFLOWS) {
      for (const [, expression] of text.matchAll(/\$\{\{([\s\S]*?)\}\}/g)) {
        if ((expression!.match(/secrets\./gi)?.length ?? 0) > 1) several.push(`${name}: \${{${expression}}}`);
      }
    }
    expect(several).toEqual([]);
  });

  it("gives each Expo token only to its own environment's jobs (QM-139)", () => {
    const expo = USES.filter((use) => use.secret.startsWith("EXPO_"));
    expect(new Set(expo.map((use) => `${use.workflow} ${use.secret} ${use.environment}`))).toEqual(
      new Set([
        "mobile-eas.yml EXPO_DEV_TOKEN dev",
        "mobile-eas.yml EXPO_PRODUCTION_TOKEN production-release",
        "mobile-eas-update.yml EXPO_DEV_TOKEN dev",
        "mobile-eas-update.yml EXPO_PRODUCTION_TOKEN production-release",
      ]),
    );
  });

  it("publishes a preview or production update only after an approval in the same run attempt (QM-139)", () => {
    // production-release has no reviewer: re-running only the publish job would reuse an old approval.
    const text = WORKFLOWS.find((workflow) => workflow.name === "mobile-eas-update.yml")!.text;
    expect(text).toMatch(/^ {2}approve:\n(?: {4}.*\n)*? {4}environment: production\n/m);
    expect(text).toMatch(/^ {6}attempt: \$\{\{ steps\.approved\.outputs\.attempt \}\}$/m);
    expect(text).toMatch(
      /^ {2}publish-release:\n {4}needs: approve\n {4}if: inputs\.channel != 'dev' && needs\.approve\.outputs\.attempt == format\('\{0\}', github\.run_attempt\)\n/m,
    );
  });

  it("gives the e2e suite only the dev secrets it needs, in its one job (QM-142)", () => {
    const e2e = USES.filter((use) => use.workflow === "e2e-dev.yml");
    expect(new Set(e2e.map((use) => `${use.job} ${use.environment} ${use.secret}`))).toEqual(
      new Set(["e2e dev DEV_DATABASE_URL", "e2e dev DEV_SEED_DEMO_PASSWORD"]),
    );
  });

  it("lets the e2e workflow write nothing but the tested commit's status, from a job with no secret (QM-142, QM-154)", () => {
    const text = WORKFLOWS.find((workflow) => workflow.name === "e2e-dev.yml")!.text;
    // Workflow-wide: read only. The e2e job, which runs Playwright and holds the secrets, adds nothing.
    expect(text).toMatch(/^permissions:\n {2}contents: read\n/m);
    const job = () => /^ {2}([A-Za-z0-9_-]+):\n((?: {4}.*\n|\s*\n)*)/gm;
    const jobs = new Map([...text.slice(text.indexOf("\njobs:\n")).matchAll(job())].map((match) => [match[1]!, match[2]!]));
    expect([...jobs.keys()]).toEqual(["changes", "deployed", "e2e", "report"]);
    expect(jobs.get("e2e")).not.toMatch(/^ {4}permissions:/m);
    // QM-154: the push run's path check and web wait hold no secret and add no permission.
    expect(jobs.get("changes")).not.toMatch(/^ {4}permissions:|environment:|secrets\./m);
    // QM-171: the deploy run's check holds no secret and may only read Actions runs.
    expect(jobs.get("deployed")).toMatch(/^ {4}permissions:\n {6}actions: read\n {4}outputs:/m);
    expect(jobs.get("deployed")).not.toMatch(/environment:|secrets\.|\buses:|npm |npx /);
    expect(jobs.get("report")).toMatch(/^ {4}permissions:\n {6}statuses: write\n {4}steps:/m);
    expect(jobs.get("report")).not.toMatch(/environment:|secrets\.|\buses:|actions\/checkout|npm |npx /);
    // Only from a push to main in this repository; never a pull request.
    expect(text).not.toMatch(/pull_request/);
    expect(text).toMatch(/github\.event\.workflow_run\.conclusion == 'success'/);
    expect(text).toMatch(/github\.event\.workflow_run\.event == 'push'/);
    expect(text).toMatch(/github\.event\.workflow_run\.head_branch == 'main'/);
    expect(text).toMatch(/github\.event\.workflow_run\.head_repository\.full_name == github\.repository/);
  });

  it("names no secret in a local action, which can only take one as an input", () => {
    const actionsDir = fileURLToPath(new URL("../../../../.github/actions/", import.meta.url));
    const actions = existsSync(actionsDir)
      ? readdirSync(actionsDir, { recursive: true, encoding: "utf8" }).filter((file) => /\.ya?ml$/.test(file))
      : [];
    for (const file of actions) {
      expect(readFileSync(`${actionsDir}${file}`, "utf8"), file).not.toMatch(/secrets\s*[.[]/i);
    }
  });

  it("can place every line under jobs: in a job", () => {
    expect(UNRECOGNISED).toEqual([]);
  });

  it("fails closed on a job whose keys are not four spaces in", () => {
    // Keys at three spaces: the four-space `environment:` is an env variable, not the job's.
    const bypass = [
      "jobs:",
      "  sneaky:",
      "   runs-on: ubuntu-latest",
      "   env:",
      "    environment: production-release",
      "    DATABASE_URL: ${{ secrets.DATABASE_URL }}",
      "   steps:",
      "     - run: echo",
    ].join("\n");
    const parsed = secretUses("bypass.yml", bypass);
    expect(parsed.unrecognised).toEqual(["bypass.yml:3:    runs-on: ubuntu-latest"]);
    // The same layout at four spaces parses as intended.
    const honest = secretUses("honest.yml", ["jobs:", "  ok:", "    environment: production-release", "    steps:", "      - env:", "          DATABASE_URL: ${{ secrets.DATABASE_URL }}", "        run: echo"].join("\n"));
    expect(honest.unrecognised).toEqual([]);
    expect(honest.uses).toEqual([{ workflow: "honest.yml", job: "ok", environment: "production-release", secret: "DATABASE_URL" }]);
  });

  it("passes the production DATABASE_URL only as a step's env, never to a whole job", () => {
    for (const { name, text } of WORKFLOWS) {
      for (const line of text.split("\n").filter((l) => l.includes("secrets.DATABASE_URL"))) {
        // QM-174: the migration guard reads it as POOLED_DATABASE_URL, to compare with the direct URL.
        expect(line, name).toMatch(/^ {10}(?:POOLED_)?DATABASE_URL: \$\{\{ secrets\.DATABASE_URL \}\}$/);
      }
    }
  });

  it("passes DIRECT_DATABASE_URL only as a step's env, and only to deploy-migrate.yml's migrate jobs (QM-174)", () => {
    for (const { name, text } of WORKFLOWS) {
      for (const line of text.split("\n").filter((l) => l.includes("secrets.DIRECT_DATABASE_URL"))) {
        expect(line, name).toMatch(/^ {10}(?:DIRECT_)?DATABASE_URL: \$\{\{ secrets\.DIRECT_DATABASE_URL \}\}$/);
      }
    }
    const direct = USES.filter((use) => use.secret === "DIRECT_DATABASE_URL");
    expect(new Set(direct.map((use) => `${use.workflow} ${use.job} ${use.environment}`))).toEqual(
      new Set([
        "deploy-migrate.yml dev dev",
        "deploy-migrate.yml production-preflight production-release",
        "deploy-migrate.yml production-migrate production-release",
      ]),
    );
  });

  it("reaches secrets only as secrets.NAME, never every secret at once", () => {
    for (const { name, text } of WORKFLOWS) {
      expect(text, name).not.toMatch(/secrets:\s*inherit/i);
      // Expression names are case-insensitive: toJson(secrets), join(secrets.*, ','),
      // SECRETS.X and secrets['X'] all reach secrets this scan would not see.
      for (const [, expression] of text.matchAll(/\$\{\{([\s\S]*?)\}\}/g)) {
        const odd = expression!.replace(/\bsecrets\.[A-Za-z_][A-Za-z0-9_]*\b(?![.[*])/g, "").match(/secrets/i);
        expect(odd, `${name}: \${{${expression}}}`).toBeNull();
      }
    }
  });

  it("uses no YAML anchors, aliases or merge keys, which could carry a secret into another job", () => {
    for (const { name, text } of WORKFLOWS) {
      expect(text, name).not.toMatch(/^\s*<<\s*:/m);
      expect(text, name).not.toMatch(/(?::|^\s*-)\s+[&*][A-Za-z0-9_-]+(?:\s|$)/m);
    }
  });

  it("keeps the deploy key's jobs apart from the release secrets", () => {
    // The `production` environment holds only the key: its two jobs install nothing (QM-106).
    const keyJobs = USES.filter((use) => use.environment === "production" && use.workflow === "deploy-migrate.yml");
    expect(new Set(keyJobs.map((use) => use.secret))).toEqual(new Set(["PRODUCTION_BRANCH_DEPLOY_KEY"]));
  });
});
