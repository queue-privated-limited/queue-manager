import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

/**
 * QM-154: the dev e2e workflow also runs after merges that change only the web app or the suite,
 * which "Migrate & Deploy" (and so its `workflow_run`) never sees. These read the workflow's text
 * and run its path script, so a change that drops a trigger path, the web wait or its cap, or lets
 * a push run test a commit the deploy run will test too, fails here before review. A tripwire, not
 * a proof: review still reads every workflow change.
 */
const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const WORKFLOW = readFileSync(join(ROOT, ".github/workflows/e2e-dev.yml"), "utf8");
const DEPLOY = readFileSync(join(ROOT, ".github/workflows/deploy-migrate.yml"), "utf8");
const RENDER_DEV = readFileSync(join(ROOT, "render.dev.yaml"), "utf8");
const lines = WORKFLOW.split("\n");

/** The lines of every `run: |` block. */
function runBlocks(): string[] {
  const out: string[] = [];
  let indent = -1;
  for (const line of lines) {
    const start = /^(\s*)(?:- )?run: \|\s*$/.exec(line);
    if (start) {
      indent = start[1]!.length;
      continue;
    }
    if (indent >= 0 && line.trim() !== "" && line.search(/\S/) <= indent) indent = -1;
    if (indent >= 0) out.push(line);
  }
  return out;
}

/** The `run: |` script of the step with this name, dedented. */
function stepScript(name: string): string {
  const at = lines.findIndex((line) => line.trim() === `- name: ${name}`);
  expect(at, `step "${name}"`).toBeGreaterThanOrEqual(0);
  const stepIndent = lines[at]!.search(/\S/);
  const out: string[] = [];
  let runIndent = -1;
  for (const line of lines.slice(at + 1)) {
    if (line.trim() !== "" && line.search(/\S/) <= stepIndent) break;
    if (runIndent < 0) {
      const start = /^(\s*)run: \|\s*$/.exec(line);
      if (start) runIndent = start[1]!.length;
      continue;
    }
    if (line.trim() !== "" && line.search(/\S/) <= runIndent) break;
    out.push(line);
  }
  const body = out.filter((line) => line.trim() !== "");
  const margin = Math.min(...body.map((line) => line.search(/\S/)));
  return out.map((line) => line.slice(margin)).join("\n");
}

/** A top-level YAML list under `key:` at `indent` spaces, as plain strings. */
function listUnder(text: string, key: string, indent: number): string[] {
  const all = text.split("\n");
  const at = all.findIndex((line) => line === `${" ".repeat(indent)}${key}:`);
  expect(at, key).toBeGreaterThanOrEqual(0);
  const items: string[] = [];
  for (const line of all.slice(at + 1)) {
    const item = new RegExp(`^ {${indent + 2}}- "?([^"]+)"?$`).exec(line);
    if (!item) break;
    items.push(item[1]!);
  }
  return items;
}

const SCRATCH = mkdtempSync(join(tmpdir(), "qm-e2e-dev-workflow-"));
afterAll(() => rmSync(SCRATCH, { recursive: true, force: true }));

/** A git repository with one commit, then a second commit that changes `files`; runs the path step on that push. */
function pathStep(files: string[], before?: string): { status: number | null; output: string; stdout: string } {
  const repo = mkdtempSync(join(SCRATCH, "repo-"));
  const env: NodeJS.ProcessEnv = { NODE_ENV: "test", PATH: process.env.PATH ?? "", HOME: repo, GIT_CONFIG_NOSYSTEM: "1" };
  const git = (...args: string[]) =>
    spawnSync("git", ["-c", "user.name=qm", "-c", "user.email=qm@example.com", "-c", "commit.gpgsign=false", ...args], {
      cwd: repo,
      env,
      encoding: "utf8",
    }).stdout.trim();
  git("init", "-q");
  writeFileSync(join(repo, "README.md"), "base\n");
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  const base = git("rev-parse", "HEAD");
  for (const file of files) {
    mkdirSync(dirname(join(repo, file)), { recursive: true });
    writeFileSync(join(repo, file), "changed\n");
  }
  git("add", "-A");
  git("commit", "-q", "-m", "change");
  const head = git("rev-parse", "HEAD");
  const output = join(repo, "..", `${head}.out`);
  writeFileSync(output, "");
  const run = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", stepScript("Skip when the API deploy will run the suite")], {
    cwd: repo,
    env: { ...env, BEFORE: before ?? base, PUSHED_SHA: head, GITHUB_OUTPUT: output },
    encoding: "utf8",
  });
  return { status: run.status, output: readFileSync(output, "utf8"), stdout: run.stdout };
}

/**
 * Runs the web wait with stubbed curl (one /version.json commit per poll), gh (one compare result per
 * call; "fail" exits 1) and sleep, so it ends as soon as a poll succeeds.
 */
function waitStep(pushed: string, served: string[], compares: string[]): { status: number | null; stdout: string; ghCalls: number } {
  const dir = mkdtempSync(join(SCRATCH, "wait-"));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(dir, "served"), served.map((commit) => JSON.stringify({ commit })).join("\n") + "\n");
  writeFileSync(join(dir, "compares"), compares.join("\n") + "\n");
  const stub = (name: string, body: string) => writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  // Each stub takes the next line of its file, counting calls in <file>.n.
  const next = (file: string) =>
    `n=$(cat "${dir}/${file}.n" 2>/dev/null || echo 0); n=$((n + 1)); echo "$n" > "${dir}/${file}.n"; line=$(sed -n "\${n}p" "${dir}/${file}")`;
  stub("curl", `${next("served")}; [ -n "$line" ] || exit 22; echo "$line"`);
  stub("gh", `${next("compares")}; [ -n "$line" ] && [ "$line" != "fail" ] || exit 1; echo "$line"`);
  stub("sleep", "exit 0");
  const run = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", stepScript("Wait for the dev web app to serve the pushed commit")], {
    env: { NODE_ENV: "test", PATH: `${bin}:${process.env.PATH ?? ""}`, PUSHED_SHA: pushed, GITHUB_REPOSITORY: "o/r" },
    encoding: "utf8",
    timeout: 20_000,
  });
  let ghCalls = 0;
  try {
    ghCalls = Number(readFileSync(join(dir, "compares.n"), "utf8").trim());
  } catch {
    ghCalls = 0;
  }
  return { status: run.status, stdout: run.stdout, ghCalls };
}

describe("dev e2e workflow (QM-154)", () => {
  it("runs on pushes to main that change the web app, the suite or this workflow", () => {
    expect(WORKFLOW).toMatch(
      /^ {2}push:\n {4}branches: \[main\]\n {4}paths:\n {6}- "apps\/mobile\/\*\*"\n {6}- "e2e\/\*\*"\n {6}- "\.github\/workflows\/e2e-dev\.yml"\n {2}workflow_dispatch:\n/m,
    );
    // Still after each successful dev deploy, as since QM-142, one run at a time.
    expect(WORKFLOW).toMatch(/^ {2}workflow_run:\n {4}workflows: \["Migrate & Deploy \(dev on merge, production on tag\)"\]\n/m);
    // On the suite's job only: a push run that stops in `changes`, or is still waiting for the web
    // app, never joins the group, so it can't displace a deploy run's waiting suite.
    expect(WORKFLOW).not.toMatch(/^concurrency:/m);
    expect(WORKFLOW).toMatch(/^ {2}e2e:\n(?: {4}.*\n| {6}.*\n)*? {4}concurrency:\n {6}group: e2e-dev\n {6}cancel-in-progress: false\n/m);
  });

  it("skips the push run when deploy-migrate.yml's push paths changed: its run tests the commit", () => {
    const deployPaths = listUnder(DEPLOY, "paths", 4);
    expect(deployPaths).toContain("apps/api/**");
    const script = stepScript("Skip when the API deploy will run the suite");
    const listed = /^DEPLOY_PATHS="([^"]+)"$/m.exec(script)?.[1]?.split(" ");
    expect(listed).toEqual(deployPaths);
    // The e2e job runs a push only when this step said so.
    expect(WORKFLOW).toMatch(/^ {4}needs: changes$/m);
    expect(WORKFLOW).toContain("needs.changes.result == 'success' &&\n       needs.changes.outputs.run == 'true'");
  });

  it("runs the suite for web, e2e and workflow-only pushes", () => {
    for (const files of [["apps/mobile/src/App.tsx"], ["e2e/specs/visitor.spec.ts"], [".github/workflows/e2e-dev.yml"], ["apps/mobile/app.json", "e2e/README.md"]]) {
      const run = pathStep(files);
      expect(run.status, files.join()).toBe(0);
      expect(run.output, files.join()).toBe("run=true\n");
    }
  });

  it("leaves the commit to the deploy run when the push also changed an API path", () => {
    for (const file of ["apps/api/src/app.ts", "packages/shared/src/index.ts", "package-lock.json", "render.dev.yaml", ".github/workflows/deploy-migrate.yml"]) {
      const run = pathStep(["apps/mobile/src/App.tsx", file]);
      expect(run.status, file).toBe(0);
      expect(run.output, file).toBe("run=false\n");
    }
    // Patterns match paths, not files in the checkout, and a nested package.json is not the root one.
    expect(pathStep(["apps/mobile/package.json"]).output).toBe("run=true\n");
  });

  it("runs the suite when it can't tell what the push changed", () => {
    expect(pathStep(["apps/api/src/app.ts"], "0".repeat(40)).output).toBe("run=true\n");
    expect(pathStep(["apps/api/src/app.ts"], "not-a-sha").output).toBe("run=true\n");
    // A well-formed commit id this clone doesn't have.
    expect(pathStep(["apps/api/src/app.ts"], "a".repeat(40)).output).toBe("run=true\n");
  });

  it("waits at most 15 minutes for the dev web app to serve the pushed commit, then fails", () => {
    const wait = stepScript("Wait for the dev web app to serve the pushed commit");
    expect(WORKFLOW).toMatch(/^ {8}if: steps\.paths\.outputs\.run == 'true'$/m);
    expect(wait).toContain('"https://app.dev.shubham-yadav.in/version.json?t=${SECONDS}"');
    expect(wait).toContain("DEADLINE=$((SECONDS + 900))");
    expect(wait).toContain('if [ "${WEB}" = "${PUSHED_SHA}" ]; then');
    expect(wait).toMatch(/if \[ "\$\{SECONDS\}" -ge "\$\{DEADLINE\}" \]; then\n\s+echo "::error::The dev web app did not serve \$\{PUSHED_SHA\} within 15 minutes[^\n]*\n\s+exit 1\n/);
    // The job's own limit leaves room for the whole wait.
    expect(WORKFLOW).toMatch(/^ {2}changes:\n {4}if: github\.event_name == 'push' && github\.ref == 'refs\/heads\/main'\n {4}runs-on: ubuntu-latest\n {4}timeout-minutes: 20\n/m);
  });

  it("accepts the pushed commit, or a newer one containing it, and asks again after a failed compare", () => {
    const pushed = "1".repeat(40);
    const newer = "2".repeat(40);
    expect(waitStep(pushed, [pushed], []).stdout).toContain(`The dev web app serves ${pushed}.`);
    // The compare call fails once, then reports that the served commit contains the pushed one.
    const run = waitStep(pushed, [newer, newer], ["fail", "ahead"]);
    expect(run.status).toBe(0);
    expect(run.stdout).toContain(`serves ${newer}, a newer commit that contains ${pushed}`);
    expect(run.ghCalls).toBe(2);
    // A served value that isn't a commit id never reaches the compare call.
    expect(waitStep(pushed, ["../../x", pushed], []).ghCalls).toBe(0);
  });

  it("waits for every push because the dev web app rebuilds every commit (no buildFilter)", () => {
    // If the web service gets a buildFilter, an e2e-only push would no longer redeploy it and the
    // wait would time out: teach the wait which pushes it skips before adding one.
    const web = RENDER_DEV.slice(RENDER_DEV.indexOf("name: queue-manager-web-dev"));
    expect(web).toMatch(/^ {4}autoDeployTrigger: commit$/m);
    expect(RENDER_DEV).not.toMatch(/buildFilter/);
  });

  it("tests and marks the pushed commit on a push", () => {
    expect(WORKFLOW).toContain("ref: ${{ github.event.workflow_run.head_sha || github.sha }}");
    expect(WORKFLOW).toContain("SHA: ${{ github.event.workflow_run.head_sha || github.sha }}");
    expect(WORKFLOW).toContain(
      "  report:\n    needs: [changes, e2e]\n" +
        "    # Also for a push whose wait for the web app failed or was cancelled (`e2e` then skips).\n" +
        "    if: >-\n      always() && (github.event_name == 'workflow_run' || github.event_name == 'push') &&\n" +
        "      (needs.e2e.result != 'skipped' ||\n" +
        "       (github.event_name == 'push' && (needs.changes.result == 'failure' || needs.changes.result == 'cancelled')))\n",
    );
  });

  it("gives secrets to steps only through env, and only in the e2e job", () => {
    const blocks = runBlocks();
    expect(blocks.length).toBeGreaterThan(20);
    expect(blocks.filter((line) => line.includes("${{"))).toEqual([]);
    expect(lines.filter((line) => /^ {8,}(?:- )?run: (?!\|)/.test(line) && line.includes("${{"))).toEqual([]);
    const secretLines = lines.filter((line) => line.includes("secrets."));
    expect(secretLines.length).toBeGreaterThan(0);
    for (const line of secretLines) expect(line).toMatch(/^ {10}[A-Z][A-Z0-9_]*: \$\{\{ secrets\.(DEV_SEED_DEMO_PASSWORD|DEV_DATABASE_URL) \}\}$/);
    // The `changes` job names no secret and no environment.
    const changes = WORKFLOW.slice(WORKFLOW.indexOf("\n  changes:\n"), WORKFLOW.indexOf("\n  e2e:\n"));
    expect(changes).not.toMatch(/secrets\.|environment:/);
  });
});
