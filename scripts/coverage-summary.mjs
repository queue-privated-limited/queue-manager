#!/usr/bin/env node
// QM-183: prints a Markdown table of each workspace's line and branch coverage, for CI's job summary.
//
//   node scripts/coverage-summary.mjs [--root <dir>] >> "$GITHUB_STEP_SUMMARY"
//
// A workspace counts when its package.json has a `test:coverage` script; its numbers come from the
// `coverage/coverage-summary.json` that vitest's json-summary reporter writes. The floors live in
// each workspace's vitest.config.ts, which fails the test run itself; this only reports. It exits 1,
// after printing the table, when a counted workspace has no report, so a workspace that stops
// measuring can't drop out of the table unnoticed.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

function parseRoot(argv) {
  const at = argv.indexOf("--root");
  if (at < 0) return resolve(dirname(fileURLToPath(import.meta.url)), "..");
  if (!argv[at + 1]) throw new Error("--root needs a directory");
  return resolve(argv[at + 1]);
}

/** The root package.json's workspaces, in its order, with `dir/*` patterns expanded one level. */
function workspaceDirs(root) {
  const patterns = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).workspaces ?? [];
  return patterns.flatMap((pattern) => {
    if (!pattern.endsWith("/*")) return [pattern];
    const parent = pattern.slice(0, -2);
    return readdirSync(join(root, parent), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => `${parent}/${entry.name}`)
      .sort();
  });
}

const cell = ({ pct, covered, total }) => `${pct}% (${covered}/${total})`;

const root = parseRoot(process.argv.slice(2));
const rows = [];
const missing = [];
for (const dir of workspaceDirs(root)) {
  const manifest = join(root, dir, "package.json");
  if (!existsSync(manifest)) continue;
  const pkg = JSON.parse(readFileSync(manifest, "utf8"));
  if (!pkg.scripts?.["test:coverage"]) continue;
  const report = join(root, dir, "coverage/coverage-summary.json");
  if (!existsSync(report)) {
    missing.push(pkg.name);
    rows.push(`| \`${pkg.name}\` | no report | no report |`);
    continue;
  }
  const { lines, branches } = JSON.parse(readFileSync(report, "utf8")).total;
  rows.push(`| \`${pkg.name}\` | ${cell(lines)} | ${cell(branches)} |`);
}

console.log(
  [
    "### Test coverage",
    "",
    "| Workspace | Lines | Branches |",
    "| :--- | ---: | ---: |",
    ...rows,
    "",
    "Each workspace's floor is in its `vitest.config.ts` (`coverage.thresholds`); a run below it fails the Test step.",
  ].join("\n"),
);
for (const name of missing) console.error(`coverage-summary: no coverage report for ${name}`);
if (missing.length > 0) process.exit(1);
