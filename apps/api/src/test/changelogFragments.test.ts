import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

/**
 * QM-177: parallel PRs all edited CHANGELOG.md's `[Unreleased]` section and conflicted on every
 * merge. A PR now adds `changes/QM-<id>.md` instead: a section name (Added, Changed, Removed,
 * Fixed or Security), a blank line, then the entry. On release, `scripts/collect-changes.mjs`
 * moves `[Unreleased]` and every fragment into the new version's section and deletes the
 * fragments. These check the committed fragments and run the script on samples in a temp dir.
 */
const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const SCRIPT = join(ROOT, "scripts/collect-changes.mjs");
const CHANGES = join(ROOT, "changes");
const SECTIONS = ["Added", "Changed", "Removed", "Fixed", "Security"];

describe("committed changelog fragments (QM-177)", () => {
  const fragments = existsSync(CHANGES) ? readdirSync(CHANGES).filter((name) => name !== "README.md") : [];

  it("has a README and only files named QM-<digits>.md", () => {
    expect(existsSync(join(CHANGES, "README.md"))).toBe(true);
    for (const name of fragments) expect(name).toMatch(/^QM-[1-9][0-9]*\.md$/);
  });

  it("starts each fragment with a section line, a blank line and a bullet", () => {
    for (const name of fragments) {
      const lines = readFileSync(join(CHANGES, name), "utf8").split("\n");
      expect(SECTIONS, name).toContain(lines[0]);
      expect(lines[1], name).toBe("");
      expect(lines[2], name).toMatch(/^- \*\*.+\(`QM-[0-9]+`/);
    }
  });

  it("passes the script's own --check", () => {
    const result = spawnSync("node", [SCRIPT, "--check"], { cwd: ROOT, encoding: "utf8" });
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  });
});

const HEADER = `# Changelog

All notable changes are documented in this file.

`;
const OLD_RELEASE = `## [0.1.0] - 2026-01-01

### Added
- **First (\`QM-1\`)**: old.
`;

describe("scripts/collect-changes.mjs (QM-177)", () => {
  let dir: string;

  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  function setup(unreleased: string, fragments: Record<string, string>): void {
    dir = mkdtempSync(join(tmpdir(), "qm-changes-"));
    writeFileSync(join(dir, "CHANGELOG.md"), `${HEADER}## [Unreleased]\n${unreleased}\n${OLD_RELEASE}`);
    mkdirSync(join(dir, "changes"));
    writeFileSync(join(dir, "changes/README.md"), "# How to\n");
    for (const [name, text] of Object.entries(fragments)) writeFileSync(join(dir, "changes", name), text);
  }

  function collect(...args: string[]) {
    return spawnSync("node", [SCRIPT, ...args, "--root", dir], { encoding: "utf8" });
  }

  const changelog = () => readFileSync(join(dir, "CHANGELOG.md"), "utf8");
  const remaining = () => readdirSync(join(dir, "changes")).sort();

  it("merges [Unreleased] and the fragments per section, in order, sorted by key, then deletes them", () => {
    setup("\n### Fixed\n- **Old fix (`QM-50`)**: kept first.\n", {
      "QM-120.md": "Fixed\n\n- **Fix 120 (`QM-120`)**: b.\n",
      "QM-9.md": "Fixed\n\n- **Fix 9 (`QM-9`)**: a.\n  More text.\n- **Second bullet (`QM-9`)**: c.\n",
      "QM-30.md": "Security\n\n- **Sec (`QM-30`)**: s.\n",
      "QM-31.md": "Added\n\n- **New (`QM-31`)**: n.\n",
      "QM-32.md": "Removed\n\n- **Gone (`QM-32`)**: r.\n",
      "QM-33.md": "Changed\n\n- **Moved (`QM-33`)**: m.\n",
    });
    const result = collect("v0.2.0", "2026-12-12");
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(changelog()).toBe(`${HEADER}## [Unreleased]

## [0.2.0] - 2026-12-12

### Added
- **New (\`QM-31\`)**: n.

### Changed
- **Moved (\`QM-33\`)**: m.

### Removed
- **Gone (\`QM-32\`)**: r.

### Fixed
- **Old fix (\`QM-50\`)**: kept first.
- **Fix 9 (\`QM-9\`)**: a.
  More text.
- **Second bullet (\`QM-9\`)**: c.
- **Fix 120 (\`QM-120\`)**: b.

### Security
- **Sec (\`QM-30\`)**: s.

${OLD_RELEASE}`);
    expect(remaining()).toEqual(["README.md"]);
  });

  it("moves [Unreleased] alone when there are no fragments", () => {
    setup("\n### Added\n- **Only (`QM-5`)**: x.\n", { ".DS_Store": "binary junk" });
    const result = collect("0.2.0", "2026-12-12");
    expect(result.status).toBe(0);
    expect(changelog()).toBe(
      `${HEADER}## [Unreleased]\n\n## [0.2.0] - 2026-12-12\n\n### Added\n- **Only (\`QM-5\`)**: x.\n\n${OLD_RELEASE}`,
    );
    expect(remaining()).toEqual([".DS_Store", "README.md"]);
  });

  it("refuses, changing nothing, when there is nothing to release", () => {
    setup("\n", {});
    const before = changelog();
    const result = collect("v0.2.0", "2026-12-12");
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/nothing to release/i);
    expect(changelog()).toBe(before);
  });

  it("refuses, changing nothing, when the version section already exists", () => {
    setup("\n", { "QM-7.md": "Fixed\n\n- **Fix (`QM-7`)**: x.\n" });
    const before = changelog();
    const result = collect("v0.1.0", "2026-12-12");
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/\[0\.1\.0\] already exists/);
    expect(changelog()).toBe(before);
    expect(remaining()).toEqual(["QM-7.md", "README.md"]);
  });

  // One test per case: each spawns node twice, so a single test for all of them outgrew the
  // 5 s timeout under the full suite's load.
  it.each([
      ["qm-7.md", "Fixed\n\n- **Fix (`QM-7`)**: x.\n"],
      ["QM-7.txt", "Fixed\n\n- **Fix (`QM-7`)**: x.\n"],
      ["QM-7.md", "Bugfix\n\n- **Fix (`QM-7`)**: x.\n"],
      ["QM-7.md", "### Fixed\n\n- **Fix (`QM-7`)**: x.\n"],
      ["QM-7.md", "Fixed\n- **Fix (`QM-7`)**: x.\n"],
      ["QM-7.md", "Fixed\n\n"],
      ["QM-7.md", "Fixed\n\n- no bold title with the key\n"],
      ["QM-7.md", "Fixed\n\n- **Fix (`QM-7`)**: x.\n## [9.9.9] - 2000-01-01\n"],
      ["QM-7.md", "Fixed\n\n- **Fix (`QM-7`)**: x.\n\n### Security\n- **Sneaky (`QM-7`)**: y.\n"],
      ["QM-7.md", "Fixed\n\n- **Fix (`QM-7`)**: x.\nunindented text\n"],
      ["QM-7.md", "Fixed\n\n- **Fix (`QM-7`)**: x.\n  ## [9.9.9] - 2000-01-01\n"],
      ["QM-7.md", "Fixed\n\n- **Fix (`QM-7`)**: x.\n   ###\n"],
      ["QM-7.md", "Fixed\n\n- **Fix (`QM-7`)**: x.\n  Some text\n  ===\n"],
      ["QM-7.md", "Fixed\n\n- **Fix (`QM-7`)**: x.\n  Some text\n  ---\n"],
  ] as const)("refuses, changing nothing, the bad fragment %s %j", (name, text) => {
    setup("\n### Added\n- **Only (`QM-5`)**: x.\n", { [name]: text });
    const before = changelog();
    const result = collect("v0.2.0", "2026-12-12");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(name);
    expect(changelog()).toBe(before);
    expect(collect("--check").status).toBe(1);
  });

  it("refuses a malformed version or date", () => {
    setup("\n### Added\n- **Only (`QM-5`)**: x.\n", {});
    expect(collect("0.2", "2026-12-12").status).toBe(1);
    expect(collect("v0.2.0", "12-12-2026").status).toBe(1);
    expect(collect("v0.2.0", "2026-13-01").status).toBe(1);
    expect(collect("v0.2.0").status).toBe(1);
  });
});
