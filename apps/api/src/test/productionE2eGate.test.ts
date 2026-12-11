import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

/**
 * QM-180: a release tag reaches the production approval only when the dev e2e suite passed on the
 * tagged commit. These read deploy-migrate.yml and run the gate's step script with a stubbed `gh`
 * (real jq on fixture responses) and a `sleep` that only moves bash's clock, so a 45-minute wait
 * ends in milliseconds. A tripwire, not a proof: review still reads every workflow change.
 */
const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const DEPLOY = readFileSync(join(ROOT, ".github/workflows/deploy-migrate.yml"), "utf8");
const E2E_DEV = readFileSync(join(ROOT, ".github/workflows/e2e-dev.yml"), "utf8");
const lines = DEPLOY.split("\n");
const STEP = "Require a green E2E (dev) on this release";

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

/** One top-level job's text, from its `  name:` line to the next job. */
function job(name: string): string {
  const start = DEPLOY.indexOf(`\n  ${name}:\n`);
  expect(start, name).toBeGreaterThanOrEqual(0);
  const next = DEPLOY.slice(start + 1).search(/\n {2}[a-z][a-z0-9-]*:\n/);
  return next < 0 ? DEPLOY.slice(start) : DEPLOY.slice(start, start + 1 + next);
}

const SCRATCH = mkdtempSync(join(tmpdir(), "qm-e2e-gate-"));
afterAll(() => rmSync(SCRATCH, { recursive: true, force: true }));

const TAG = "a".repeat(40);
const NEWER = "b".repeat(40);
const MAIN = "c".repeat(40);
const REPO = "o/r";

/**
 * Responses by route, one per call; the last one repeats. "fail" makes that call exit 1.
 * Routes: `statuses:<sha>`, `compare:<head>` (base is always the tag), `runs`, `dispatch`.
 */
type Routes = Record<string, unknown[]>;

function status(state: string, url = "https://github.com/o/r/actions/runs/1") {
  return { context: "E2E (dev)", state, target_url: url };
}
function run(id: number, runStatus: string, conclusion: string | null, headSha = MAIN) {
  return { id, status: runStatus, conclusion, head_sha: headSha, html_url: `https://github.com/o/r/actions/runs/${id}` };
}

/**
 * `gh api [-X POST] <path> [-q <jq>] [-f k=v ...]`: logs the call, then answers with the route's
 * next response (the last one repeats) through real jq. Bash, not node: the wait test makes ~150 calls.
 */
const GH_STUB = String.raw`#!/bin/bash
dir="%{GH_STUB_DIR}"
echo "$*" >> "%{dir}/calls"
[ "$1" = api ] || exit 2
shift
path="" filter=""
while [ $# -gt 0 ]; do
  case "$1" in
    -q|--jq) filter="$2"; shift 2 ;;
    -X|-f|-F) shift 2 ;;
    *) [ -n "%{path}" ] || path="$1"; shift ;;
  esac
done
re_status='^repos/o/r/commits/([0-9a-f]{40})/statuses([?].*)?$'
re_compare='^repos/o/r/compare/[0-9a-f]{40}[.][.][.]([^?]+)$'
if [[ "%{path}" =~ %{re_status} ]]; then key="statuses_%{BASH_REMATCH[1]}"
elif [[ "%{path}" =~ %{re_compare} ]]; then key="compare_%{BASH_REMATCH[1]}"
elif [[ "%{path}" == "repos/o/r/actions/workflows/e2e-dev.yml/runs?"* ]]; then key=runs
elif [ "%{path}" = "repos/o/r/actions/workflows/e2e-dev.yml/dispatches" ]; then key=dispatch
else echo "unexpected gh call: %{path}" >&2; exit 3; fi
file="%{dir}/%{key}.json"
[ -f "%{file}" ] || { echo "no route for %{key}" >&2; exit 1; }
n=$(cat "%{file}.n" 2>/dev/null || echo 0); n=$((n + 1)); echo "%{n}" > "%{file}.n"
total=$(wc -l < "%{file}"); [ "%{n}" -le "%{total}" ] || n=%{total}
body=$(sed -n "%{n}p" "%{file}")
[ "%{body}" != '"fail"' ] || exit 1
if [ -z "%{filter}" ]; then echo "%{body}"; else jq -r "%{filter}" <<< "%{body}"; fi
`.replaceAll("%{", "${");

/** `curl <dev web /version.json>`: the `web` route's next response; "fail" exits 22. */
const CURL_STUB = String.raw`#!/bin/bash
file="%{GH_STUB_DIR}/web.json"
echo "curl $*" >> "%{GH_STUB_DIR}/calls"
n=$(cat "%{file}.n" 2>/dev/null || echo 0); n=$((n + 1)); echo "%{n}" > "%{file}.n"
total=$(wc -l < "%{file}"); [ "%{n}" -le "%{total}" ] || n=%{total}
body=$(sed -n "%{n}p" "%{file}")
[ "%{body}" != '"fail"' ] || exit 22
echo "%{body}"
`.replaceAll("%{", "${");

/**
 * Runs the gate's step script with the stubs; returns its exit, output and every gh/curl call.
 * By default the dev web app serves MAIN, a commit ahead of the tag.
 */
function gate(given: Routes): { status: number | null; stdout: string; calls: string[] } {
  const routes: Routes = { web: [{ commit: MAIN }], [`compare:${MAIN}`]: [{ status: "ahead" }], ...given };
  const dir = mkdtempSync(join(SCRATCH, "gate-"));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  // Each route's responses, one JSON document per line, in <dir>/<route with : as _>.json.
  for (const [route, bodies] of Object.entries(routes)) {
    writeFileSync(join(dir, `${route.replace(":", "_")}.json`), bodies.map((body) => JSON.stringify(body)).join("\n") + "\n");
  }
  writeFileSync(join(bin, "gh"), GH_STUB, { mode: 0o755 });
  writeFileSync(join(bin, "curl"), CURL_STUB, { mode: 0o755 });
  // A sleep that only advances bash's SECONDS, so the deadline is reached without waiting.
  const script = `sleep() { SECONDS=$((SECONDS + \${1%s})); }\n${stepScript(STEP)}`;
  const result = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", script], {
    env: {
      NODE_ENV: "test",
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      GH_TOKEN: "x",
      GH_STUB_DIR: dir,
      REPO,
      GITHUB_SHA: TAG,
      GITHUB_REF_NAME: "v1.2.3",
      DEV_WEB_VERSION_URL: "https://app.dev.example/version.json",
    },
    encoding: "utf8",
    timeout: 30_000,
  });
  let calls: string[] = [];
  try {
    calls = readFileSync(join(dir, "calls"), "utf8").trim().split("\n");
  } catch {
    calls = [];
  }
  return { status: result.status, stdout: result.stdout + result.stderr, calls };
}

const dispatches = (calls: string[]) => calls.filter((call) => call.includes("/dispatches"));
const NO_NEWER = { [`compare:main`]: [{ status: "identical", commits: [] }] };

describe("production e2e gate (QM-180)", () => {
  it("passes at once when the tagged commit has a green E2E (dev) status", () => {
    const result = gate({ [`statuses:${TAG}`]: [[status("success"), status("failure")]] });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`E2E (dev) passed on ${TAG}`);
    expect(dispatches(result.calls)).toEqual([]);
  });

  it("fails at once on a red status on the tagged commit, without dispatching", () => {
    // The newest E2E (dev) status counts; older ones and other contexts don't.
    const result = gate({ [`statuses:${TAG}`]: [[{ context: "CI", state: "success" }, status("failure"), status("success")]] });
    expect(result.status).toBe(1);
    expect(result.stdout).toMatch(/::error::E2E \(dev\) is failure on a{40}/);
    expect(result.stdout).toContain("Re-run that e2e run");
    expect(dispatches(result.calls)).toEqual([]);
  });

  it("treats an errored (cancelled) status on the tagged commit as no result, and dispatches", () => {
    const result = gate({
      [`statuses:${TAG}`]: [[status("error")]],
      ...NO_NEWER,
      runs: [{ workflow_runs: [] }, { workflow_runs: [run(5, "completed", "success")] }],
      dispatch: [{}],
    });
    expect(result.status).toBe(0);
    expect(dispatches(result.calls)).toHaveLength(1);
  });

  it("accepts a green status on a newer main commit that contains the tagged one", () => {
    const result = gate({
      [`statuses:${TAG}`]: [[]],
      "compare:main": [{ status: "ahead", commits: [{ sha: NEWER }, { sha: MAIN }] }],
      [`statuses:${MAIN}`]: [[status("failure")]],
      [`statuses:${NEWER}`]: [[status("success")]],
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`${NEWER}, a newer commit on main that contains ${TAG}`);
    expect(dispatches(result.calls)).toEqual([]);
  });

  it("checks the newer commits again every 5 polls while it waits", () => {
    const result = gate({
      [`statuses:${TAG}`]: [[]],
      "compare:main": [{ status: "identical", commits: [] }, { status: "ahead", commits: [{ sha: NEWER }] }],
      [`statuses:${NEWER}`]: [[status("success")]],
      runs: [{ workflow_runs: [] }, { workflow_runs: [run(9, "in_progress", null)] }],
      dispatch: [{}],
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`${NEWER}, a newer commit on main that contains ${TAG}`);
    expect(result.calls.filter((call) => call.includes(`/compare/${TAG}...main`))).toHaveLength(2);
    expect(result.calls.filter((call) => call.includes(`/commits/${TAG}/statuses`))).toHaveLength(6);
  });

  it("dispatches the suite once when no status is there, and passes when that run passes", () => {
    const result = gate({
      [`statuses:${TAG}`]: [[]],
      ...NO_NEWER,
      runs: [
        { workflow_runs: [run(40, "completed", "success")] },
        { workflow_runs: [run(40, "completed", "success")] },
        { workflow_runs: [run(41, "queued", null), run(40, "completed", "success")] },
        { workflow_runs: [run(41, "completed", "success"), run(40, "completed", "success")] },
      ],
      dispatch: [{}],
    });
    expect(result.status).toBe(0);
    expect(dispatches(result.calls)).toEqual(["api -X POST repos/o/r/actions/workflows/e2e-dev.yml/dispatches -f ref=main"]);
    expect(result.stdout).toContain("passed against dev serving");
    expect(result.stdout).toContain("https://github.com/o/r/actions/runs/41");
  });

  it("dispatches only once the dev web app serves the tag or a newer commit", () => {
    const OLD = "d".repeat(40);
    const result = gate({
      [`statuses:${TAG}`]: [[]],
      ...NO_NEWER,
      web: ["fail", { commit: "not-a-sha" }, { commit: OLD }, { commit: TAG }],
      [`compare:${OLD}`]: [{ status: "behind" }],
      [`compare:${TAG}`]: [{ status: "identical" }],
      runs: [{ workflow_runs: [] }, { workflow_runs: [run(2, "completed", "success", TAG)] }],
      dispatch: [{}],
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`Waiting for the dev web app to serve ${TAG} or a newer commit (it serves ${OLD})`);
    // Three polls waited on the web app before the one dispatch.
    const firstDispatch = result.calls.findIndex((call) => call.includes("/dispatches"));
    expect(result.calls.slice(0, firstDispatch).filter((call) => call.startsWith("curl "))).toHaveLength(4);
    expect(dispatches(result.calls)).toHaveLength(1);
  });

  it("passes when the tagged commit's own run turns green while the dispatched one waits", () => {
    const result = gate({
      [`statuses:${TAG}`]: [[], [], [status("success")]],
      ...NO_NEWER,
      runs: [{ workflow_runs: [] }, { workflow_runs: [run(7, "queued", null)] }],
      dispatch: [{}],
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`E2E (dev) passed on ${TAG}`);
  });

  it("fails when the dispatched run fails", () => {
    const result = gate({
      [`statuses:${TAG}`]: [[]],
      ...NO_NEWER,
      runs: [{ workflow_runs: [] }, { workflow_runs: [run(3, "completed", "failure")] }],
      dispatch: [{}],
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("::error::The e2e run dispatched for v1.2.3 (https://github.com/o/r/actions/runs/3) ended failure");
    expect(dispatches(result.calls)).toHaveLength(1);
  });

  it("dispatches again once when the dispatched run is cancelled, then fails on a second cancel", () => {
    const result = gate({
      [`statuses:${TAG}`]: [[]],
      ...NO_NEWER,
      runs: [
        { workflow_runs: [] },
        { workflow_runs: [run(3, "completed", "cancelled")] },
        { workflow_runs: [run(3, "completed", "cancelled")] },
        { workflow_runs: [run(4, "completed", "cancelled"), run(3, "completed", "cancelled")] },
      ],
      dispatch: [{}],
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("was cancelled; dispatching it again");
    expect(result.stdout).toContain("(https://github.com/o/r/actions/runs/4) ended cancelled");
    expect(dispatches(result.calls)).toHaveLength(2);
  });

  it("refuses a dispatched run whose commit doesn't contain the release", () => {
    const result = gate({
      [`statuses:${TAG}`]: [[]],
      ...NO_NEWER,
      runs: [{ workflow_runs: [] }, { workflow_runs: [run(3, "completed", "success", NEWER)] }],
      dispatch: [{}],
      [`compare:${NEWER}`]: [{ status: "behind" }],
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain(`::error::The e2e run dispatched for v1.2.3 tested ${NEWER}, which doesn't contain ${TAG}`);
  });

  it("warns on each failed dispatch and stops after three in a row", () => {
    const result = gate({
      [`statuses:${TAG}`]: [[]],
      ...NO_NEWER,
      runs: [{ workflow_runs: [] }],
      dispatch: ["fail"],
    });
    expect(result.status).toBe(1);
    expect(result.stdout.match(/::warning::Could not dispatch e2e-dev\.yml/g)).toHaveLength(3);
    expect(result.stdout).toContain("::error::Could not dispatch e2e-dev.yml three times in a row");
  });

  it("gives up after 45 minutes with an error that says what to do, retrying failed API calls", () => {
    const result = gate({
      [`statuses:${TAG}`]: ["fail", []],
      "compare:main": ["fail", { status: "identical", commits: [] }],
      runs: ["fail", { workflow_runs: [] }],
      dispatch: ["fail", {}],
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toMatch(/::error::No green E2E \(dev\) for v1\.2\.3 \(a{40}\) within 45 minutes; production was not touched\. Re-run the failed jobs/);
    // A failed dispatch is tried again; a successful one is never repeated.
    expect(dispatches(result.calls)).toHaveLength(2);
    // Polls once a minute: about 45 status reads, not thousands.
    const reads = result.calls.filter((call) => call.includes(`/commits/${TAG}/statuses`)).length;
    expect(reads).toBeGreaterThan(40);
    expect(reads).toBeLessThan(50);
  }, 30_000); // ~150 stubbed gh calls

  it("runs in production-preflight after the dev check, before the approval, with no secret", () => {
    const preflight = job("production-preflight");
    const steps = [...preflight.matchAll(/^ {6}- name: (.+)$/gm)].map((match) => match[1]);
    expect(steps.slice(-2)).toEqual(["Wait until dev is healthy on this release", STEP]);
    expect(job("production-branch-check")).toMatch(/^ {4}needs: production-preflight$/m);
    // statuses: read to read E2E (dev), actions: write to dispatch e2e-dev.yml and read its runs.
    expect(preflight).toMatch(/^ {4}permissions:\n {6}contents: read\n {6}actions: write[^\n]*\n {6}statuses: read[^\n]*\n/m);
    const step = preflight.slice(preflight.indexOf(`- name: ${STEP}`));
    expect(step).toMatch(
      /^ {8}env:\n {10}GH_TOKEN: \$\{\{ github\.token \}\}\n {10}REPO: \$\{\{ github\.repository \}\}\n {10}DEV_WEB_VERSION_URL: https:\/\/app\.dev\.shubham-yadav\.in\/version\.json\n {8}run: \|\n/m,
    );
    expect(step).not.toMatch(/secrets\./);
    expect(stepScript(STEP)).not.toContain("${{");
    // The job's own limit leaves room for every wait: 5 + 30 + 30 + 45 minutes.
    expect(Number(/^ {4}timeout-minutes: (\d+)$/m.exec(preflight)?.[1])).toBeGreaterThanOrEqual(115);
  });

  it("dispatches e2e-dev.yml the way it accepts a dispatch: from main", () => {
    expect(E2E_DEV).toMatch(/^ {2}workflow_dispatch:$/m);
    expect(E2E_DEV).toContain("(github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main')");
    expect(stepScript(STEP)).toContain("-f ref=main");
  });
});
