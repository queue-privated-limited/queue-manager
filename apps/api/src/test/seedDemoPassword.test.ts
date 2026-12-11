import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

/**
 * QM-175: the production demo seed once fell back to the public demo password (it is in this
 * public repository) when SEED_DEMO_PASSWORD was unset. A "Re-run failed jobs" on
 * production-migrate skips the preflight that checks the secret, so a missing or renamed secret
 * could have given production working demo staff logins with a published password.
 *
 * The seeds now fail closed, before they touch a database: no password, or the public one against
 * a database that isn't local, stops them. The production seed step checks the secret itself too.
 */
const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const API = join(ROOT, "apps/api");
const TSX = join(ROOT, "node_modules/tsx/dist/cli.mjs");
// A host that never resolves (RFC 6761), so a seed that got past the check can't reach anything.
const REMOTE_URL = "postgresql://seed:seed@db.example.invalid:5432/queue_manager";
const PUBLIC_DEMO_PASSWORD = "DemoPass123!";

// Run from an empty directory, so `dotenv/config` finds no .env to fill the variables back in;
// `--tsconfig` keeps the API's `@/` import alias working from there.
const EMPTY_DIR = mkdtempSync(join(tmpdir(), "qm-175-seed-"));
afterAll(() => rmSync(EMPTY_DIR, { recursive: true, force: true }));

function runSeed(script: string, env: Record<string, string>) {
  const result = spawnSync(process.execPath, [TSX, "--tsconfig", join(API, "tsconfig.json"), join(API, "prisma", script)], {
    cwd: EMPTY_DIR,
    env: { PATH: process.env.PATH ?? "", NODE_ENV: "test", ...env },
    encoding: "utf8",
    timeout: 60_000,
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

describe("seeds refuse to run without a private demo password (QM-175)", () => {
  const cases: Array<[string, Record<string, string>]> = [
    ["seed.ts", { DATABASE_URL: REMOTE_URL }],
    ["seed.ts", { DATABASE_URL: REMOTE_URL, SEED_DEMO_PASSWORD: "" }],
    ["seed.ts", { DATABASE_URL: REMOTE_URL, SEED_DEMO_PASSWORD: PUBLIC_DEMO_PASSWORD }],
    ["seed-dev.ts", { DATABASE_URL: REMOTE_URL, SEED_DEV_DATA: "true", SEED_DEMO_PASSWORD: PUBLIC_DEMO_PASSWORD }],
  ];

  it.each(cases)("%s stops before touching the database (%j)", (script, env) => {
    const { status, output } = runSeed(script, env);
    expect(status).not.toBe(0);
    expect(output).toMatch(/Refusing to seed: SEED_DEMO_PASSWORD/);
    // It never got as far as connecting.
    expect(output).not.toMatch(/db\.example\.invalid|ENOTFOUND|Can't reach database/);
    // And never prints a password.
    expect(output).not.toContain(PUBLIC_DEMO_PASSWORD);
  }, 90_000);
});

/** One step of a workflow job: its text from `- name:` up to the next step or job. */
function stepText(workflow: string, name: string): string {
  const lines = readFileSync(join(ROOT, ".github/workflows", workflow), "utf8").split("\n");
  const start = lines.findIndex((line) => line === `      - name: ${name}`);
  expect(start, `step "${name}" in ${workflow}`).toBeGreaterThanOrEqual(0);
  let end = start + 1;
  while (end < lines.length && !/^ {6}- name: |^ {2}\S|^\S/.test(lines[end] ?? "")) end++;
  return lines.slice(start, end).join("\n");
}

describe("the workflow's seed steps check the secret themselves (QM-175)", () => {
  // "Re-run failed jobs" on production-migrate starts after production-preflight, so the seed step
  // can't rely on the preflight's check.
  const steps: Array<[string, string, string]> = [
    ["deploy-migrate.yml", "Seed the production database (only when asked)", "npm run db:seed --workspace=@qm/api"],
    ["deploy-migrate.yml", "Seed the dev database", "npm run db:seed:dev --workspace=@qm/api"],
  ];

  it.each(steps)("%s: %s", (workflow, name, command) => {
    const text = stepText(workflow, name);
    const run = text.slice(text.indexOf("run: |"));
    expect(text, "a block `run: |` script").toContain("run: |");
    // Secrets reach the step only through `env`, never spliced into the script.
    expect(text).toMatch(/^ {10}SEED_DEMO_PASSWORD: \$\{\{ secrets\.[A-Z_]+ \}\}$/m);
    expect(run).not.toContain("${{");
    // The check comes first and fails the step; the seed runs only after it.
    const check = run.indexOf('if [ -z "${SEED_DEMO_PASSWORD}" ]; then');
    expect(check).toBeGreaterThan(0);
    expect(run.slice(check, run.indexOf("fi", check))).toMatch(/::error::.*\n\s+exit 1/);
    expect(run.indexOf(command)).toBeGreaterThan(check);
  });
});
