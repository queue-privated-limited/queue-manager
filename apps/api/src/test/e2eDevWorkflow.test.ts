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

/** A wait that reaches its cap polls about 40 times, each a few stubbed processes: allow for a loaded runner. */
const WAIT_TIMEOUT = 60_000;

interface Stubs {
  /** What the dev API's /health reports, one commit per poll; the last repeats. "" = no answer. */
  api?: string[];
  /** What the dev web app's /version.json reports, one commit per poll; the last repeats. "" = no answer. */
  web?: string[];
  /** The compare API's status for each served commit, one per call; the last repeats. "fail" = the call fails. */
  compares?: Record<string, string[]>;
  /** The jobs API's answer for the deploy run (gh's --jq filter runs on it with jq); absent = the call fails. */
  jobs?: unknown;
  /** A commit's statuses as the statuses API lists them (gh's --jq filter runs on them); "fail" = the call fails; absent = none. */
  statuses?: Record<string, unknown>;
  /** Real seconds each curl call takes, as on a loaded machine. */
  curlSeconds?: number;
}

/** Takes the next line of "$1" (the last one once they run out) into $line, counting calls in "$1.n". */
const NEXT_LINE = String.raw`next_line() {
  [ -f "$1" ] || return 1
  n=$(( $(cat "$1.n" 2>/dev/null || echo 0) + 1 )); echo "$n" > "$1.n"
  line="$(sed -n "$n"p "$1")"
  [ "$n" -le "$(wc -l < "$1")" ] || line="$(tail -n 1 "$1")"
}`;
const CURL_STUB = String.raw`#!/bin/bash
NEXT_LINE
echo "$*" >> "$STUB_DIR/curl.log"
[ "$CURL_SECONDS" = 0 ] || /bin/sleep "$CURL_SECONDS"
host=web
case "$*" in *api.dev.shubham-yadav.in*) host=api ;; esac
n=$(( $(cat "$STUB_DIR/$host.polls" 2>/dev/null || echo 0) + 1 )); echo "$n" > "$STUB_DIR/$host.polls"
next_line "$STUB_DIR/$host" || exit 22
[ -n "$line" ] || exit 22
printf '{"commit":"%s"}\n' "$line"
`.replace("NEXT_LINE", NEXT_LINE);
const GH_STUB = String.raw`#!/bin/bash
NEXT_LINE
echo "$*" >> "$STUB_DIR/gh.log"
case "$*" in
  *"-X POST"*) exit 0 ;;
  *"/compare/"*)
    next_line "$STUB_DIR/compare-$(printf %s "$2" | sed "s|.*\.\.\.||")" || exit 1
    [ "$line" != fail ] || exit 1
    echo "$line" ;;
  *"/jobs"*) [ -f "$STUB_DIR/jobs.json" ] || exit 1; jq -r "$4" "$STUB_DIR/jobs.json" ;;
  *"/commits/"*"/statuses"*)
    f="$STUB_DIR/statuses-$(printf %s "$2" | cut -d/ -f5).json"
    [ -f "$f" ] || { echo "[]" | jq -r "$4"; exit 0; }
    [ "$(cat "$f")" != '"fail"' ] || exit 1
    jq -r "$4" "$f" ;;
  *) exit 1 ;;
esac
`.replace("NEXT_LINE", NEXT_LINE);

/**
 * QM-171: runs a step's script from the repository root with stubbed curl, gh and sleep. In the step
 * itself `sleep` advances bash's SECONDS instead of waiting, so a deadline is reached in polls, not in
 * real time. Unset first, SECONDS is a plain variable that no longer counts real time too (QM-231).
 * Returns the polls per host, curl's and gh's calls and what the step wrote to its output and summary.
 */
function runStep(step: string, env: Record<string, string>, stubs: Stubs = {}) {
  const dir = mkdtempSync(join(SCRATCH, "step-"));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const lines = (name: string, values: string[]) => writeFileSync(join(dir, name), values.join("\n") + "\n");
  if (stubs.api) lines("api", stubs.api);
  if (stubs.web) lines("web", stubs.web);
  for (const [served, statuses] of Object.entries(stubs.compares ?? {})) lines(`compare-${served}`, statuses);
  if (stubs.jobs !== undefined) writeFileSync(join(dir, "jobs.json"), JSON.stringify(stubs.jobs));
  for (const [commit, list] of Object.entries(stubs.statuses ?? {})) writeFileSync(join(dir, `statuses-${commit}.json`), JSON.stringify(list));
  writeFileSync(join(bin, "curl"), CURL_STUB, { mode: 0o755 });
  writeFileSync(join(bin, "gh"), GH_STUB, { mode: 0o755 });
  writeFileSync(join(bin, "sleep"), "#!/bin/bash\nexit 0\n", { mode: 0o755 });
  writeFileSync(join(dir, "output"), "");
  writeFileSync(join(dir, "summary"), "");
  const script = `unset SECONDS; SECONDS=0\nsleep() { SECONDS=$((SECONDS + $1)); }\n${stepScript(step)}`;
  const run = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", script], {
    cwd: ROOT,
    env: {
      NODE_ENV: "test",
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      HOME: dir,
      STUB_DIR: dir,
      CURL_SECONDS: String(stubs.curlSeconds ?? 0),
      GITHUB_REPOSITORY: "o/r",
      GITHUB_OUTPUT: join(dir, "output"),
      GITHUB_STEP_SUMMARY: join(dir, "summary"),
      ...env,
    },
    encoding: "utf8",
    timeout: 60_000,
  });
  const read = (name: string) => {
    try {
      return readFileSync(join(dir, name), "utf8");
    } catch {
      return "";
    }
  };
  const gh = read("gh.log").split("\n").filter(Boolean);
  return {
    status: run.status,
    stdout: run.stdout,
    output: read("output"),
    summary: read("summary"),
    apiPolls: Number(read("api.polls") || 0),
    webPolls: Number(read("web.polls") || 0),
    compareCalls: gh.filter((call) => call.includes("/compare/")).length,
    gh,
    curl: read("curl.log").split("\n").filter(Boolean),
  };
}

/** The web wait of a push run (QM-154). */
function waitStep(pushed: string, served: string[], compares: Record<string, string[]>) {
  return runStep("Wait for the dev web app to serve the pushed commit", { PUSHED_SHA: pushed, GH_TOKEN: "t" }, { web: served, compares });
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
    expect(WORKFLOW).toMatch(/^ {4}needs: \[changes, deployed\]$/m);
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

  it("accepts the pushed commit, or a newer one containing it, and asks again after a failed compare", { timeout: WAIT_TIMEOUT }, () => {
    const pushed = "1".repeat(40);
    const newer = "2".repeat(40);
    expect(waitStep(pushed, [pushed], {}).stdout).toContain(`The dev web app serves ${pushed}.`);
    // The compare call fails once, then reports that the served commit contains the pushed one.
    const run = waitStep(pushed, [newer], { [newer]: ["fail", "ahead"] });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain(`serves ${newer}, a newer commit that contains ${pushed}`);
    expect(run.compareCalls).toBe(2);
    // A served value that isn't a commit id never reaches the compare call.
    expect(waitStep(pushed, ["../../x", pushed], {}).compareCalls).toBe(0);
    // QM-171: an older or unrelated commit keeps the wait going until its 15-minute cap.
    for (const status of ["behind", "diverged"]) {
      const stale = waitStep(pushed, [newer], { [newer]: [status] });
      expect(stale.status, status).toBe(1);
      expect(stale.webPolls, status).toBeGreaterThanOrEqual(45);
    }
  });

  // QM-231: real time counted towards the simulated deadline, so a loaded machine polled too few times.
  it("moves the simulated clock only when the step sleeps, however long its commands take", { timeout: WAIT_TIMEOUT }, () => {
    const pushed = "1".repeat(40);
    const run = runStep(
      "Wait for the dev web app to serve the pushed commit",
      { PUSHED_SHA: pushed, GH_TOKEN: "t" },
      { web: ["", pushed], curlSeconds: 1.1 },
    );
    expect(run.status).toBe(0);
    expect(run.curl.map((call) => /\?t=(\d+)/.exec(call)?.[1])).toEqual(["0", "20"]);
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
    // The report job's `if` (QM-171 added the deploy check): see the QM-171 tests below.
    expect(WORKFLOW).toContain("       (github.event_name == 'push' && (needs.changes.result == 'failure' || needs.changes.result == 'cancelled')) ||\n");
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

/**
 * QM-171: a deploy run can succeed without deploying (its dev job skips a superseded commit), and
 * later merges can redeploy dev while a suite waits. These run the workflow's steps with stubbed
 * curl, gh and sleep: the suite runs only after a deploy run that deployed its commit, the wait ends
 * once dev serves that commit or a newer one that contains it, and the status names what dev served.
 */
describe("dev e2e workflow after a superseded or overtaken deploy (QM-171)", () => {
  const DEPLOYED = "d".repeat(40);
  const NEWER = "e".repeat(40);
  const OLDER = "c".repeat(40);
  const UNRELATED = "f".repeat(40);
  const DEPLOY_STEP = "Deploy this exact commit to dev";
  const DEV_WAIT_STEP = "Wait until dev serves this commit and its database is ready";
  const CHECK_STEP = "Skip when the deploy run didn't deploy its commit";
  const WAIT_STEP = "Wait for dev, and record what it serves";

  /** The deploy run's jobs as the jobs API lists them: dev deployed `DEPLOYED`, unless overridden. */
  function deployRun(dev: Record<string, unknown> | null) {
    const devJob = {
      name: "dev",
      conclusion: "success",
      head_sha: DEPLOYED,
      steps: [
        { name: "Preflight (dev secrets, and skip if a newer API change is on main)", conclusion: "success" },
        { name: DEPLOY_STEP, conclusion: "success" },
        { name: DEV_WAIT_STEP, conclusion: "success" },
      ],
    };
    const production = { name: "production-preflight", conclusion: "skipped", head_sha: DEPLOYED, steps: [] };
    return { total_count: 2, jobs: dev === null ? [production] : [{ ...devJob, ...dev }, production] };
  }
  const checkDeploy = (jobs?: unknown) =>
    runStep(CHECK_STEP, { GH_TOKEN: "t", DEPLOY_RUN_ID: "42", DEPLOYED_SHA: DEPLOYED }, jobs === undefined ? {} : { jobs });
  const waitForDev = (deployed: string, stubs: Stubs) => runStep(WAIT_STEP, { GH_TOKEN: "t", DEPLOYED_SHA: deployed }, stubs);
  const mark = (env: Record<string, string>, statuses: Record<string, unknown> = {}) =>
    runStep("Mark the tested commit", {
      GH_TOKEN: "t",
      SHA: DEPLOYED,
      RESULT: "success",
      CHANGES: "skipped",
      DEPLOY_CHECK: "success",
      API: "",
      WEB: "",
      COVERED: "",
      RUN_URL: "https://example.invalid/run",
      ...env,
    }, { statuses });
  const posts = (gh: string[]) => gh.filter((call) => call.includes("-X POST"));

  it("checks the deploy run's dev job in a secretless job before the suite", () => {
    expect(WORKFLOW).toMatch(
      /^ {2}deployed:\n(?: {4}#.*\n)* {4}if: >-\n {6}github\.event_name == 'workflow_run' &&\n {6}github\.event\.workflow_run\.conclusion == 'success' &&\n {6}github\.event\.workflow_run\.event == 'push' &&\n {6}github\.event\.workflow_run\.head_branch == 'main' &&\n {6}github\.event\.workflow_run\.head_repository\.full_name == github\.repository\n {4}runs-on: ubuntu-latest\n {4}timeout-minutes: 5\n {4}permissions:\n {6}actions: read\n/m,
    );
    expect(WORKFLOW).toMatch(/^ {4}needs: \[changes, deployed\]$/m);
    expect(WORKFLOW).toContain("needs.deployed.result == 'success' &&\n       needs.deployed.outputs.run == 'true'");
    // The steps it reads must exist under these names in the deploy workflow.
    expect(DEPLOY).toContain(`      - name: ${DEPLOY_STEP}\n`);
    expect(DEPLOY).toContain(`      - name: ${DEV_WAIT_STEP}\n`);
    expect(DEPLOY).toMatch(/^ {2}dev:\n/m);
    const deployed = WORKFLOW.slice(WORKFLOW.indexOf("\n  deployed:\n"), WORKFLOW.indexOf("\n  e2e:\n"));
    expect(deployed).not.toMatch(/secrets\.|environment:/);
  });

  it("runs the suite when the dev job deployed the run's commit", () => {
    const run = checkDeploy(deployRun({}));
    expect(run.status).toBe(0);
    expect(run.output).toBe("run=true\n");
    expect(run.gh).toEqual(["api repos/o/r/actions/runs/42/jobs?filter=latest --jq " + run.gh[0]!.split(" --jq ")[1]]);
  });

  it("skips the suite when the deploy run didn't deploy its commit", () => {
    const cases: Record<string, Record<string, unknown> | null> = {
      // A newer API change was on main: the preflight skipped every later step, the job succeeded.
      superseded: {
        steps: [
          { name: "Preflight (dev secrets, and skip if a newer API change is on main)", conclusion: "success" },
          { name: DEPLOY_STEP, conclusion: "skipped" },
          { name: DEV_WAIT_STEP, conclusion: "skipped" },
        ],
      },
      "dev job skipped": { conclusion: "skipped", steps: [] },
      "dev job failed": { conclusion: "failure" },
      "another commit": { head_sha: OLDER },
      "no dev job": null,
    };
    for (const [name, dev] of Object.entries(cases)) {
      const run = checkDeploy(deployRun(dev));
      expect(run.status, name).toBe(0);
      expect(run.output, name).toBe("run=false\n");
      expect(run.stdout, name).toContain(`didn't deploy ${DEPLOYED}`);
    }
  });

  it("runs the suite, with a warning, when the deploy run can't be read", () => {
    const run = checkDeploy();
    expect(run.status).toBe(0);
    expect(run.output).toBe("run=true\n");
    expect(run.gh.length).toBe(3);
    expect(run.stdout).toContain("::warning::");
  });

  it("shares one compare script between the two waits, and keeps the 10-minute cap", () => {
    expect(WORKFLOW).not.toContain("/compare/");
    expect(stepScript("Wait for the dev web app to serve the pushed commit")).toContain("bash .github/scripts/serves-commit.sh ");
    const wait = stepScript(WAIT_STEP);
    expect(wait).toContain("bash .github/scripts/serves-commit.sh ");
    expect(wait).toContain("DEADLINE=$((SECONDS + 600))");
  });

  it("ends the wait at once when dev serves the deployed commit", () => {
    const run = waitForDev(DEPLOYED, { api: [DEPLOYED], web: [DEPLOYED] });
    expect(run.status).toBe(0);
    expect(run.apiPolls).toBe(1);
    expect(run.compareCalls).toBe(0);
    expect(run.output).toBe(`api=${DEPLOYED}\nweb=${DEPLOYED}\ncovered=true\n`);
  });

  it("ends the wait at once when dev serves a newer commit that contains the deployed one", () => {
    const run = waitForDev(DEPLOYED, { api: [NEWER], web: [DEPLOYED], compares: { [NEWER]: ["ahead"] } });
    expect(run.status).toBe(0);
    expect(run.apiPolls).toBe(1);
    expect(run.output).toBe(`api=${NEWER}\nweb=${DEPLOYED}\ncovered=true\n`);
    expect(run.summary).toContain(`API commit: \`${NEWER}\``);
    expect(run.summary).toContain(`Deployed commit: \`${DEPLOYED}\``);
    // A failed compare call is asked again.
    const retried = waitForDev(DEPLOYED, { api: [NEWER], web: [NEWER], compares: { [NEWER]: ["fail", "ahead"] } });
    expect(retried.status).toBe(0);
    expect(retried.apiPolls).toBe(1);
    expect(retried.output).toContain("covered=true\n");
  });

  it("keeps waiting, up to its cap, while dev serves an older or unrelated commit, then tests what it serves", { timeout: WAIT_TIMEOUT }, () => {
    for (const [served, status] of [
      [OLDER, "behind"],
      [UNRELATED, "diverged"],
    ] as const) {
      const run = waitForDev(DEPLOYED, { api: [DEPLOYED], web: [served], compares: { [served]: [status] } });
      expect(run.status, status).toBe(0);
      expect(run.apiPolls, status).toBeGreaterThanOrEqual(40);
      expect(run.output, status).toBe(`api=${DEPLOYED}\nweb=${served}\ncovered=false\n`);
      expect(run.stdout, status).toContain(`::warning::The dev web app serves ${served}`);
    }
  });

  it("fails when dev doesn't answer within 10 minutes", { timeout: WAIT_TIMEOUT }, () => {
    const run = waitForDev(DEPLOYED, { api: [""], web: [DEPLOYED] });
    expect(run.status).toBe(1);
    expect(run.apiPolls).toBeGreaterThanOrEqual(40);
  });

  it("doesn't compare on a push run, which waited for the web app already", () => {
    const run = waitForDev("", { api: [OLDER], web: [NEWER] });
    expect(run.status).toBe(0);
    expect(run.apiPolls).toBe(1);
    expect(run.compareCalls).toBe(0);
    expect(run.output).toBe(`api=${OLDER}\nweb=${NEWER}\ncovered=false\n`);
  });

  it("marks the commits dev served when they contain the deployed one, and names them", () => {
    const run = mark({ API: NEWER, WEB: NEWER, COVERED: "true" });
    expect(run.status).toBe(0);
    const sent = posts(run.gh);
    expect(sent).toHaveLength(2);
    expect(sent[0]).toContain(`statuses/${DEPLOYED} `);
    expect(sent[1]).toContain(`statuses/${NEWER} `);
    for (const call of sent) expect(call).toContain("state=success");
    for (const call of sent) expect(call).toContain("dev served API eeeeeee, web eeeeeee");
    // The deployed commit itself: one status, no note.
    const exact = posts(mark({ API: DEPLOYED, WEB: DEPLOYED, COVERED: "true" }).gh);
    expect(exact).toHaveLength(1);
    expect(exact[0]).not.toContain("dev served");
    // After the cap dev may serve something else: only the deployed commit is marked, naming it.
    const other = posts(mark({ API: DEPLOYED, WEB: OLDER, COVERED: "false" }).gh);
    expect(other).toHaveLength(1);
    expect(other[0]).toContain(`statuses/${DEPLOYED} `);
    expect(other[0]).toContain("dev served API ddddddd, web ccccccc");
    // A served value that isn't a commit id is never used.
    expect(posts(mark({ API: "../x", WEB: DEPLOYED, COVERED: "true" }).gh)).toHaveLength(1);
  });

  it("never overwrites a newer served commit's own result, nor marks it when that can't be read", () => {
    // The newer commit's own run (its own specs) may already have marked it, red or green.
    const own = mark({ API: DEPLOYED, WEB: NEWER, COVERED: "true", RESULT: "success" }, { [NEWER]: [{ context: "E2E (dev)", state: "failure" }] });
    expect(own.status).toBe(0);
    expect(posts(own.gh)).toHaveLength(1);
    expect(posts(own.gh)[0]).toContain(`statuses/${DEPLOYED} `);
    // Other contexts don't count; an unreadable list does: skip.
    expect(posts(mark({ API: DEPLOYED, WEB: NEWER, COVERED: "true" }, { [NEWER]: [{ context: "CI", state: "success" }] }).gh)).toHaveLength(2);
    expect(posts(mark({ API: DEPLOYED, WEB: NEWER, COVERED: "true" }, { [NEWER]: "fail" }).gh)).toHaveLength(1);
  });

  it("keeps every status description within GitHub's 140 characters", () => {
    const script = stepScript("Mark the tested commit");
    const descriptions = [...script.matchAll(/DESCRIPTION="([^"$]+)"/g)].map((match) => match[1]!);
    expect(descriptions.length).toBeGreaterThanOrEqual(5);
    const suffix = " (dev served API 1234567, web 1234567)";
    for (const description of descriptions) expect((description + suffix).length, description).toBeLessThanOrEqual(140);
  });

  it("marks the commit 're-run it' when the deploy run couldn't be checked", () => {
    expect(WORKFLOW).toContain(
      "  report:\n    needs: [changes, deployed, e2e]\n" +
        "    # Also for a push whose wait for the web app failed or was cancelled, and for a deploy run whose\n" +
        "    # check failed or was cancelled (`e2e` then skips). Not for a deploy run that didn't deploy.\n" +
        "    if: >-\n      always() && (github.event_name == 'workflow_run' || github.event_name == 'push') &&\n" +
        "      (needs.e2e.result != 'skipped' ||\n" +
        "       (github.event_name == 'push' && (needs.changes.result == 'failure' || needs.changes.result == 'cancelled')) ||\n" +
        "       (github.event_name == 'workflow_run' && (needs.deployed.result == 'failure' || needs.deployed.result == 'cancelled')))\n",
    );
    const sent = posts(mark({ RESULT: "skipped", DEPLOY_CHECK: "failure" }).gh);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("state=error");
  });
});
