import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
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

/** The lines of the title step's `run: |` block, dedented. */
function runScript(): string {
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
  const body = out.filter((line) => line.trim() !== "");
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

describe("PR title workflow (QM-164)", () => {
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
});
