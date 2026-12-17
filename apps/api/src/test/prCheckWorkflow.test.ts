import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * QM-164: the PR title check. Dependabot's `chore(deps): ` titles are exempt from the QM key rule,
 * but only for a PR Dependabot opened. `github.actor` is whoever triggered the run, so once the
 * owner pressed "Update branch" on a Dependabot PR the check failed; the exemption reads the PR's
 * author instead. These read the workflow's text and run its script, so a change that brings back
 * `github.actor` or puts an expression in the script fails here before review.
 */
const WORKFLOW = readFileSync(fileURLToPath(new URL("../../../../.github/workflows/pr-check.yml", import.meta.url)), "utf8");
const lines = WORKFLOW.split("\n");

const TITLE_STEP = "Enforce Conventional Commit + Jira Key (QM-XX) in PR Title";
const CHANGELOG_STEP = "Changes go in changes/QM-<id>.md; only a release PR edits CHANGELOG.md";

/** The lines of the named step's `run: |` block, dedented. */
function runScript(step = TITLE_STEP): string {
  const out: string[] = [];
  let indent = -1;
  let inStep = false;
  for (const line of lines) {
    const name = /^\s*- name: (.*)$/.exec(line);
    if (name) inStep = name[1] === step;
    const start = /^(\s*)(?:- )?run: \|\s*$/.exec(line);
    if (start) {
      if (inStep) indent = start[1]!.length;
      continue;
    }
    if (indent >= 0 && line.trim() !== "" && line.search(/\S/) <= indent) indent = -1;
    if (indent >= 0) out.push(line);
  }
  const body = out.filter((line) => line.trim() !== "");
  if (body.length === 0) throw new Error(`no run script for step "${step}"`);
  const margin = Math.min(...body.map((line) => line.search(/\S/)));
  return out.map((line) => line.slice(margin)).join("\n");
}

/** Runs the title script as the workflow would, with only these env values. */
function check(author: string, title: string): number | null {
  return spawnSync("bash", ["-e", "-c", runScript()], {
    env: { NODE_ENV: "test", PATH: process.env.PATH ?? "", PR_AUTHOR: author, PR_TITLE: title },
    encoding: "utf8",
  }).status;
}

describe("PR title workflow (QM-164, QM-197)", () => {
  it("exempts Dependabot by the PR's author, never by who triggered the run", () => {
    expect(WORKFLOW).not.toMatch(/github\.actor|github\.triggering_actor/);
    expect(WORKFLOW).toMatch(/^ {10}PR_AUTHOR: \$\{\{ github\.event\.pull_request\.user\.login \}\}$/m);
    expect(runScript()).toContain('"$PR_AUTHOR" == "dependabot[bot]"');
  });

  it("passes the title and author to the script through env only", () => {
    expect(runScript()).not.toContain("${{");
    const expressions = lines.filter((line) => line.includes("${{") && !/^ {2}group: /.test(line));
    expect(expressions).toEqual([
      "          PR_TITLE: ${{ github.event.pull_request.title }}",
      "          PR_AUTHOR: ${{ github.event.pull_request.user.login }}",
      "          GH_TOKEN: ${{ github.token }}",
      "          REPO: ${{ github.repository }}",
      "          PR_NUMBER: ${{ github.event.pull_request.number }}",
      "          PR_TITLE: ${{ github.event.pull_request.title }}",
    ]);
  });

  it("accepts a Dependabot PR's chore(deps) title, whoever updated the branch", () => {
    expect(check("dependabot[bot]", "chore(deps): bump vitest from 3.2.3 to 3.2.4")).toBe(0);
  });

  it("keeps the QM key rule for every other author and title", () => {
    expect(check("octocat", "chore(deps): bump vitest from 3.2.3 to 3.2.4")).toBe(1);
    expect(check("dependabot[bot]", "Bump vitest from 3.2.3 to 3.2.4")).toBe(1);
    expect(check("octocat", "fix(QM-164): exempt Dependabot PR titles by author")).toBe(0);
    expect(check("octocat", "fix: no key")).toBe(1);
  });

  /**
   * QM-197: Dependabot titles dev-dependency updates `chore(deps-dev): ...` (PRs 213 and 219), and
   * the exemption matched only `chore(deps):`, so those PRs failed a required check.
   */
  it("accepts a Dependabot PR's chore(deps-dev) title, from Dependabot only", () => {
    expect(check("dependabot[bot]", "chore(deps-dev): bump x from 1.0.0 to 1.0.1")).toBe(0);
    expect(check("octocat", "chore(deps-dev): bump x from 1.0.0 to 1.0.1")).toBe(1);
    expect(check("dependabot[bot]", "chore(deps): bump x from 1.0.0 to 1.0.1")).toBe(0);
    expect(check("dependabot[bot]", "chore(deps-devx): bump x from 1.0.0 to 1.0.1")).toBe(1);
    expect(check("dependabot[bot]", "chore(deps-): bump x from 1.0.0 to 1.0.1")).toBe(1);
  });
});

/**
 * QM-177: a PR records its change in `changes/QM-<id>.md`; only the release PR, titled
 * `chore(QM-<id>): prepare release vX.Y.Z ...`, edits CHANGELOG.md (by running
 * scripts/collect-changes.mjs). The check lists the PR's files with `gh api`; here a fake `gh` on
 * PATH records its arguments and answers with the given files, or fails when told to.
 */
describe("CHANGELOG.md check (QM-177)", () => {
  function changelogCheck(title: string, files: string[], ghFails = false) {
    const bin = mkdtempSync(join(tmpdir(), "qm-fake-gh-"));
    try {
      const gh = join(bin, "gh");
      writeFileSync(
        gh,
        [
          "#!/bin/bash",
          'echo "$@" > "$(dirname "$0")/args"',
          'if [[ -n "$FAKE_GH_FAIL" ]]; then exit 1; fi',
          'printf "%s" "$FAKE_FILES"',
        ].join("\n"),
      );
      chmodSync(gh, 0o755);
      // GitHub runs `run:` scripts with `bash -e {0}`; `-o pipefail` too when `shell: bash` is set.
      const result = spawnSync("bash", ["-e", "-c", runScript(CHANGELOG_STEP)], {
        env: {
          NODE_ENV: "test",
          PATH: `${bin}:${process.env.PATH ?? ""}`,
          GH_TOKEN: "fake",
          REPO: "owner/repo",
          PR_NUMBER: "42",
          PR_TITLE: title,
          FAKE_FILES: files.join("\n"),
          ...(ghFails ? { FAKE_GH_FAIL: "1" } : {}),
        },
        encoding: "utf8",
      });
      return { status: result.status, args: readFileSync(join(bin, "args"), "utf8") };
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  }

  it("runs as its own job, reading the PR's files with the job's read-only token", () => {
    expect(WORKFLOW).toMatch(/^ {2}changelog:$/m);
    expect(WORKFLOW).toMatch(/^ {2}pull-requests: read$/m);
    expect(runScript(CHANGELOG_STEP)).not.toContain("${{");
    const { args } = changelogCheck("feat(QM-9): add x", ["apps/api/x.ts"]);
    expect(args).toContain("repos/owner/repo/pulls/42/files");
    expect(args).toContain("--paginate");
    expect(args).toContain("previous_filename");
  });

  it("passes a PR that leaves CHANGELOG.md alone", () => {
    expect(changelogCheck("feat(QM-9): add x", ["apps/api/x.ts", "changes/QM-9.md"]).status).toBe(0);
    expect(changelogCheck("feat(QM-9): add x", ["docs/CHANGELOG.md", "CHANGELOG.md.bak"]).status).toBe(0);
    expect(changelogCheck("feat(QM-9): add x", []).status).toBe(0);
  });

  it("fails any other PR that changes CHANGELOG.md, a Dependabot title included", () => {
    expect(changelogCheck("feat(QM-9): add x", ["apps/api/x.ts", "CHANGELOG.md"]).status).toBe(1);
    expect(changelogCheck("chore(deps): bump vitest from 3.2.3 to 3.2.4", ["CHANGELOG.md"]).status).toBe(1);
    expect(changelogCheck("chore(QM-9): prepare release notes", ["CHANGELOG.md"]).status).toBe(1);
    expect(changelogCheck("fix(QM-9): prepare release v1.2.3", ["CHANGELOG.md"]).status).toBe(1);
    expect(changelogCheck("chore(QM-9): prepare release v1.2.3x", ["CHANGELOG.md"]).status).toBe(1);
  });

  it("lets the release PR change CHANGELOG.md", () => {
    expect(changelogCheck("chore(QM-177): prepare release v0.11.0", ["CHANGELOG.md", "changes/QM-1.md"]).status).toBe(0);
    expect(changelogCheck("chore(QM-177): prepare release v0.11.0 (Sprint 14)", ["CHANGELOG.md"]).status).toBe(0);
    expect(changelogCheck("chore(QM-148): prepare v0.10.0 release (clinic review)", ["CHANGELOG.md"]).status).toBe(0);
  });

  it("fails closed when the file list can't be read", () => {
    expect(changelogCheck("feat(QM-9): add x", [], true).status).not.toBe(0);
  });
});
