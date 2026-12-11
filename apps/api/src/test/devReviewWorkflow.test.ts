import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { REVIEW_REASON_CODES } from "@qm/shared";
import { describe, expect, it } from "vitest";

/**
 * QM-132: the dev-only clinic review workflow. These read the workflow's text, so a change that
 * widens what it can reach fails here before review. A tripwire, not a proof: code review still
 * reads every change to the workflow.
 */
const WORKFLOW = readFileSync(fileURLToPath(new URL("../../../../.github/workflows/dev-review-clinics.yml", import.meta.url)), "utf8");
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

describe("dev review workflow (QM-132)", () => {
  it("runs only by hand, from main, one at a time, with read-only permissions", () => {
    expect(WORKFLOW).toMatch(/^on:\n {2}workflow_dispatch:\n/m);
    expect(WORKFLOW).not.toMatch(/^ {2}(push|pull_request|pull_request_target|schedule|workflow_run|workflow_call|repository_dispatch):/m);
    expect(WORKFLOW).toMatch(/^ {4}if: github\.ref == 'refs\/heads\/main'$/m);
    expect(WORKFLOW).toMatch(/^permissions:\n {2}contents: read\n\n/m);
    expect(WORKFLOW).toMatch(/^concurrency:\n {2}group: dev-review-clinics\n {2}cancel-in-progress: false$/m);
  });

  it("reads DEV_DATABASE_URL and no other secret, in the dev environment only (QM-134)", () => {
    expect(WORKFLOW.match(/secrets\.[A-Za-z_]+/g)).toEqual(["secrets.DEV_DATABASE_URL"]);
    expect(WORKFLOW.match(/^\s+environment:.*$/gm)).toEqual(["    environment: dev"]);
    expect(WORKFLOW).not.toMatch(/secrets: inherit|toJSON\(secrets\)/);
    expect(WORKFLOW).toMatch(/^ {10}REVIEW_TARGET: dev$/m);
  });

  it("puts no expression inside a run script: inputs reach the shell through env only", () => {
    const blocks = runBlocks();
    expect(blocks.length).toBeGreaterThan(10);
    expect(blocks.filter((line) => line.includes("${{"))).toEqual([]);
    // One-line run steps too.
    expect(lines.filter((line) => /^\s+(?:- )?run: (?!\|)/.test(line) && line.includes("${{"))).toEqual([]);
    // Inputs appear only as env values.
    for (const line of lines.filter((l) => l.includes("${{ inputs."))) expect(line).toMatch(/^ {10}[A-Z_]+: \$\{\{ inputs\.\w+ \}\}$/);
  });

  it("pins every action to a commit", () => {
    const uses = lines.filter((line) => /^\s+(?:- )?uses: /.test(line));
    expect(uses.length).toBeGreaterThan(0);
    // The comment names the tag: `# v4` by hand, `# v7.2.0` when Dependabot bumps it (QM-158).
    for (const line of uses) expect(line).toMatch(/uses: [\w.-]+\/[\w.-]+@[0-9a-f]{40} # v\d+(?:\.\d+){0,2}$/);
  });

  it("offers exactly the shared reason codes, and checks them again in the shell", () => {
    const options = /^ {8}options: \[none, (.*)\]$/m.exec(WORKFLOW)?.[1]?.split(", ");
    expect(options).toEqual([...REVIEW_REASON_CODES]);
    expect(WORKFLOW).toContain(`${REVIEW_REASON_CODES.join("|")}) ;;`);
  });
});
