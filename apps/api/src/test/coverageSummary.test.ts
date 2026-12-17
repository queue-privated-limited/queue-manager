import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

/**
 * QM-183: CI's `verify` job runs every workspace's tests with coverage (`npm run test:coverage`),
 * each workspace's vitest config fails the run when coverage drops below its committed floor, and
 * `scripts/coverage-summary.mjs` writes a line and branch table per workspace to the job summary.
 * These run the script on fixture reports and check the wiring a later edit could quietly drop.
 */
const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const SCRIPT = join(ROOT, "scripts/coverage-summary.mjs");
const WORKSPACES = ["apps/api", "apps/mobile", "packages/shared", "e2e"];

function json(path: string): Record<string, any> {
  return JSON.parse(readFileSync(path, "utf8"));
}

describe("scripts/coverage-summary.mjs (QM-183)", () => {
  let dir: string;

  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  function write(path: string, value: unknown): void {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), JSON.stringify(value));
  }

  function workspace(path: string, name: string, coverage: boolean): void {
    write(`${path}/package.json`, { name, scripts: coverage ? { "test:coverage": "vitest run --coverage" } : {} });
  }

  function report(path: string, lines: [number, number, number], branches: [number, number, number]): void {
    const metric = ([covered, total, pct]: [number, number, number]) => ({ covered, total, skipped: 0, pct });
    write(`${path}/coverage/coverage-summary.json`, {
      total: { lines: metric(lines), branches: metric(branches), statements: metric(lines), functions: metric(lines) },
    });
  }

  function setup(): void {
    dir = mkdtempSync(join(tmpdir(), "qm-coverage-"));
    write("package.json", { name: "root", workspaces: ["apps/*", "e2e"] });
    workspace("apps/web", "@qm/web", true);
    workspace("apps/docs", "@qm/docs", false);
    workspace("e2e", "@qm/e2e", true);
  }

  const summarize = () => spawnSync("node", [SCRIPT, "--root", dir], { encoding: "utf8" });

  it("writes one row per workspace that measures coverage, in workspace order", () => {
    setup();
    report("apps/web", [2018, 2106, 95.82], [1572, 1729, 90.91]);
    report("e2e", [189, 305, 61.96], [149, 248, 60.08]);
    const result = summarize();
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(
      [
        "### Test coverage",
        "",
        "| Workspace | Lines | Branches |",
        "| :--- | ---: | ---: |",
        "| `@qm/web` | 95.82% (2018/2106) | 90.91% (1572/1729) |",
        "| `@qm/e2e` | 61.96% (189/305) | 60.08% (149/248) |",
        "",
        "Each workspace's floor is in its vitest config (`coverage.thresholds`); a run below it fails the Test step.",
        "",
      ].join("\n"),
    );
  });

  it("fails and names a workspace whose report is missing, still listing the rest", () => {
    setup();
    report("e2e", [1, 2, 50], [1, 4, 25]);
    const result = summarize();
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/no coverage report for @qm\/web/);
    expect(result.stdout).toContain("| `@qm/web` | no report | no report |");
    expect(result.stdout).toContain("| `@qm/e2e` | 50% (1/2) | 25% (1/4) |");
  });
});

describe("coverage wiring (QM-183)", () => {
  const rootPackage = json(join(ROOT, "package.json"));

  it("has a root test:coverage that runs every workspace's", () => {
    expect(rootPackage.scripts["test:coverage"]).toBe("npm run test:coverage --workspaces --if-present");
  });

  it.each(WORKSPACES)("%s measures coverage with the v8 provider of its own vitest version", (workspace) => {
    const pkg = json(join(ROOT, workspace, "package.json"));
    expect(pkg.scripts["test:coverage"]).toBe("vitest run --coverage");
    expect(pkg.devDependencies["@vitest/coverage-v8"]).toBe(pkg.devDependencies.vitest);
  });

  it("has Dependabot move a vitest major bump together with @vitest/coverage-v8", () => {
    const config = readFileSync(join(ROOT, ".github/dependabot.yml"), "utf8");
    expect(config).toMatch(/^ {6}vitest:\n {8}patterns: \["vitest", "@vitest\/\*"\]$/m);
  });

  it.each(WORKSPACES)("%s commits a line and branch floor in its one vitest config", async (workspace) => {
    // Exactly one config, .ts or .mts: with two, vitest silently reads only one of them.
    const configs = ["vitest.config.ts", "vitest.config.mts"].filter((name) => existsSync(join(ROOT, workspace, name)));
    expect(configs).toHaveLength(1);
    const config = (await import(pathToFileURL(join(ROOT, workspace, configs[0]!)).href)).default;
    const coverage = config.test.coverage;
    expect(coverage.provider).toBe("v8");
    expect(coverage.reporter).toContain("json-summary");
    expect(coverage.reportOnFailure).toBe(true);
    expect(coverage.thresholds.lines).toBeGreaterThan(0);
    expect(coverage.thresholds.branches).toBeGreaterThan(0);
  });

  it("holds the API's critical modules to their own floors", async () => {
    const config = (await import(pathToFileURL(join(ROOT, "apps/api/vitest.config.ts")).href)).default;
    const thresholds = config.test.coverage.thresholds;
    for (const glob of ["src/lib/auth/**", "src/lib/queue/**", "src/lib/operators/**"]) {
      expect(thresholds[glob]?.lines, glob).toBeGreaterThan(0);
      expect(thresholds[glob]?.branches, glob).toBeGreaterThan(0);
    }
  });

  it("runs the tests with coverage in CI's verify job and writes the table to the job summary", () => {
    const ci = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
    expect(ci).toMatch(/- name: Test\n\s+id: test\n\s+run: npm run test:coverage\n/);
    expect(ci).toMatch(
      /if: \$\{\{ !cancelled\(\) && steps\.test\.outcome != 'skipped' \}\}\n\s+run: node scripts\/coverage-summary\.mjs >> "\$GITHUB_STEP_SUMMARY"/,
    );
    expect(ci).not.toMatch(/run: npm test\n/);
  });
});
