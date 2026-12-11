#!/usr/bin/env node
// QM-177: collects the changelog fragments (changes/QM-<id>.md) into CHANGELOG.md on release.
//
//   node scripts/collect-changes.mjs <version> <YYYY-MM-DD>   release: see below
//   node scripts/collect-changes.mjs --check                   only validate the fragments
//   ... --root <dir>                                           use <dir> instead of the repo root
//
// Moves the current [Unreleased] content plus every fragment into a new `## [<version>] - <date>`
// section under an empty `## [Unreleased]`, then deletes the fragments. Sections come in Keep a
// Changelog order; within one, the [Unreleased] entries stay first, as written, and the fragments
// follow, sorted by issue number. It changes nothing and exits 1 if a fragment is malformed, the
// version section already exists, or there is nothing to release.
import { readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SECTIONS = ["Added", "Changed", "Removed", "Fixed", "Security"];
const FRAGMENT_NAME = /^QM-([1-9][0-9]*)\.md$/;
const UNRELEASED = "## [Unreleased]";

class Refusal extends Error {}

function parseArgs(argv) {
  const args = [...argv];
  let root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const rootAt = args.indexOf("--root");
  if (rootAt >= 0) {
    if (!args[rootAt + 1]) throw new Refusal("--root needs a directory");
    root = resolve(args[rootAt + 1]);
    args.splice(rootAt, 2);
  }
  if (args.length === 1 && args[0] === "--check") return { root, check: true };
  if (args.length !== 2) throw new Refusal("usage: collect-changes.mjs <version> <YYYY-MM-DD> | --check");
  const [rawVersion, date] = args;
  const version = /^v?([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)$/.exec(rawVersion)?.[1];
  if (!version) throw new Refusal(`not a version: ${rawVersion} (want vX.Y.Z)`);
  const day = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T00:00:00Z`) : null;
  if (!day || Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== date) {
    throw new Refusal(`not a date: ${date} (want YYYY-MM-DD)`);
  }
  return { root, check: false, version, date };
}

/** Trims blank lines from both ends of a list of lines. */
function trimBlank(lines) {
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start].trim() === "") start++;
  while (end > start && lines[end - 1].trim() === "") end--;
  return lines.slice(start, end);
}

/** Every fragment in changes/, validated, sorted by issue number. */
function readFragments(root) {
  const dir = join(root, "changes");
  const fragments = [];
  for (const name of readdirSync(dir)) {
    // Dotfiles (such as macOS's .DS_Store) are never fragments.
    if (name === "README.md" || name.startsWith(".")) continue;
    const match = FRAGMENT_NAME.exec(name);
    if (!match) throw new Refusal(`changes/${name}: a fragment is named QM-<number>.md`);
    const lines = readFileSync(join(dir, name), "utf8").replace(/\r\n/g, "\n").split("\n");
    if (!SECTIONS.includes(lines[0])) {
      throw new Refusal(`changes/${name}: the first line must be exactly one of ${SECTIONS.join(", ")}`);
    }
    if (lines[1] !== "") throw new Refusal(`changes/${name}: the second line must be blank`);
    const entry = trimBlank(lines.slice(2));
    if (!/^- \*\*.+\(`QM-[0-9]+`/.test(entry[0] ?? "")) {
      throw new Refusal(`changes/${name}: the entry must start with a bullet like "- **Title (\`QM-<id>\`)**: ..."`);
    }
    // Only bullets and their indented continuation lines, so a fragment can't add a heading:
    // not an ATX heading, even indented, nor a setext underline under an indented line.
    const stray = entry.find(
      (line, index) =>
        (line.trim() !== "" && !line.startsWith("- ") && !/^\s/.test(line)) ||
        /^\s*#{1,6}(\s|$)/.test(line) ||
        (index > 0 && /^\s/.test(entry[index - 1]) && entry[index - 1].trim() !== "" && /^\s*(=+|-+)\s*$/.test(line)),
    );
    if (stray !== undefined) {
      throw new Refusal(`changes/${name}: every line must be a "- " bullet or indented under one: ${stray}`);
    }
    fragments.push({ name, key: Number(match[1]), section: lines[0], entry });
  }
  return fragments.sort((a, b) => a.key - b.key);
}

/** Splits [Unreleased]'s body into its `### Section` entries. */
function parseUnreleased(body) {
  const sections = new Map();
  let current = null;
  for (const line of body) {
    const heading = /^### (.*)$/.exec(line);
    if (heading) {
      if (!SECTIONS.includes(heading[1])) throw new Refusal(`[Unreleased] has an unknown section: ${line}`);
      current = heading[1];
      if (!sections.has(current)) sections.set(current, []);
    } else if (current) {
      sections.get(current).push(line);
    } else if (line.trim() !== "") {
      throw new Refusal(`[Unreleased] has text outside a ### section: ${line}`);
    }
  }
  for (const [section, lines] of sections) sections.set(section, trimBlank(lines));
  return sections;
}

function release({ root, version, date }) {
  const path = join(root, "CHANGELOG.md");
  const lines = readFileSync(path, "utf8").split("\n");
  const fragments = readFragments(root);
  if (lines.some((line) => line === `## [${version}]` || line.startsWith(`## [${version}] `))) {
    throw new Refusal(`CHANGELOG.md: [${version}] already exists`);
  }
  const start = lines.indexOf(UNRELEASED);
  if (start < 0) throw new Refusal(`CHANGELOG.md has no "${UNRELEASED}" heading`);
  let end = lines.findIndex((line, index) => index > start && line.startsWith("## "));
  if (end < 0) end = lines.length;

  const sections = parseUnreleased(lines.slice(start + 1, end));
  for (const fragment of fragments) {
    sections.set(fragment.section, [...(sections.get(fragment.section) ?? []), ...fragment.entry]);
  }
  const body = [];
  for (const section of SECTIONS) {
    const entries = sections.get(section) ?? [];
    if (entries.length > 0) body.push(`### ${section}`, ...entries, "");
  }
  if (body.length === 0) throw new Refusal("nothing to release: [Unreleased] is empty and changes/ has no fragments");

  const output = [...lines.slice(0, start), UNRELEASED, "", `## [${version}] - ${date}`, "", ...body, ...lines.slice(end)];
  writeFileSync(path, output.join("\n"));
  for (const fragment of fragments) unlinkSync(join(root, "changes", fragment.name));
  console.log(`CHANGELOG.md: [${version}] - ${date} written from [Unreleased] and ${fragments.length} fragment(s).`);
}

try {
  const options = parseArgs(process.argv.slice(2));
  if (options.check) {
    const fragments = readFragments(options.root);
    console.log(`changes/: ${fragments.length} fragment(s), all valid.`);
  } else {
    release(options);
  }
} catch (error) {
  if (!(error instanceof Refusal)) throw error;
  console.error(`collect-changes: ${error.message}`);
  process.exit(1);
}
