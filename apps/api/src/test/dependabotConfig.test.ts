import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * QM-158: the Dependabot config. These read its text, so a change that lets Dependabot bump an
 * Expo-pinned package on its own, or stop security updates for one, fails here before review.
 */
const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
const CONFIG = read("../../../../.github/dependabot.yml");
const MOBILE = JSON.parse(read("../../../mobile/package.json")) as {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};
const SDK_MODULES = createRequire(fileURLToPath(new URL("../../../mobile/package.json", import.meta.url)))(
  "expo/bundledNativeModules.json",
) as Record<string, string>;

/** The text of one `- package-ecosystem:` entry. */
function ecosystem(name: string): string {
  const blocks = CONFIG.split(/^ {2}- package-ecosystem: /m).slice(1);
  const block = blocks.find((b) => b.startsWith(`"${name}"`));
  if (!block) throw new Error(`no ${name} entry`);
  return block;
}

const ALL_TYPES = '["version-update:semver-patch", "version-update:semver-minor", "version-update:semver-major"]';

/** The npm entry's ignore rules: dependency name and the rest of the rule's lines. */
function ignoreRules(): { name: string; body: string }[] {
  const ignore = ecosystem("npm").split(/^ {4}ignore:\n/m)[1] ?? "";
  return ignore
    .split(/^ {6}- /m)
    .slice(1)
    .map((rule) => ({ name: /^dependency-name: "([^"]+)"/.exec(rule)?.[1] ?? "", body: rule }));
}

/** Dependabot's `*` matches zero or more characters, `/` included. */
const matches = (pattern: string, name: string) =>
  new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\/]/g, "\\$&").replace(/\*/g, ".*")}$`).test(name);

/** Typings that follow react rather than the SDK list. */
const REACT_TYPES = ["@types/react", "@types/react-dom"];

/** QM-162: typings that stay on the lowest supported Node major (22), so only their major bumps are ignored. */
const NODE_TYPES = "@types/node";
const MAJOR_ONLY = '["version-update:semver-major"]';

/** The npm ignore rules that hold back an Expo- or React-pinned package (every rule but @types/node's). */
const pinnedRules = () => ignoreRules().filter((rule) => rule.name !== NODE_TYPES);

/** The github-actions entry's groups: group name and the rest of the group's lines. */
function actionGroups(): { name: string; body: string }[] {
  const groups = ecosystem("github-actions").split(/^ {4}groups:\n/m)[1] ?? "";
  return groups
    .split(/^ {6}(?=[\w-]+:\n)/m)
    .slice(1)
    .map((group) => ({ name: /^([\w-]+):/.exec(group)?.[1] ?? "", body: group }));
}

/** The dependencies an ignore rule matches that are neither `expo`, SDK-pinned nor react's typings. */
function ignoredButNotPinned(deps: string[]): string[] {
  const rules = ignoreRules();
  return deps.filter(
    (dep) =>
      rules.some((rule) => matches(rule.name, dep)) &&
      dep !== "expo" &&
      !(dep in SDK_MODULES) &&
      !REACT_TYPES.includes(dep),
  );
}

describe("Dependabot config (QM-158)", () => {
  it("groups minor and patch version updates into one PR per ecosystem", () => {
    for (const name of ["npm", "github-actions"]) {
      const block = ecosystem(name);
      expect(block).toMatch(/^ {4}groups:\n {6}[\w-]+:\n {8}patterns: \["\*"\]\n {8}update-types: \["minor", "patch"\]$/m);
      // Groups apply to version updates only; security updates stay one PR per advisory.
      expect(block).not.toContain("applies-to");
    }
  });

  it("ignores every package the Expo SDK pins in the mobile app", () => {
    const rules = ignoreRules();
    const deps = Object.keys({ ...MOBILE.dependencies, ...MOBILE.devDependencies });
    const pinned = deps.filter((dep) => dep === "expo" || dep in SDK_MODULES);
    expect(pinned).toEqual(expect.arrayContaining(["expo", "react", "react-dom", "react-native"]));
    for (const dep of pinned) expect(rules.some((rule) => matches(rule.name, dep)), dep).toBe(true);
  });

  it("ignores no mobile dependency the Expo SDK doesn't pin", () => {
    const deps = Object.keys({ ...MOBILE.dependencies, ...MOBILE.devDependencies });
    expect(ignoredButNotPinned(deps)).toEqual([]);
    // A library added later under a wildcard (react-native-*, @expo/*) but not pinned by the SDK
    // would silently lose its updates; the check names it instead.
    expect(ignoredButNotPinned([...deps, "react-native-not-in-sdk", "@expo/not-in-sdk"])).toEqual([
      "react-native-not-in-sdk",
      "@expo/not-in-sdk",
    ]);
  });

  it("ignores only version updates, so security updates for the pinned packages still open", () => {
    const rules = pinnedRules();
    expect(rules.length).toBeGreaterThan(0);
    for (const rule of rules) {
      expect(rule.name).not.toBe("");
      expect(rule.body).toContain(`update-types: ${ALL_TYPES}`);
      // An ignore rule's `versions` would also hold back security updates.
      expect(rule.body).not.toMatch(/versions:/);
    }
    expect(CONFIG).not.toMatch(/^\s+versions:/m);
  });

  it("leaves packages the SDK doesn't pin to Dependabot", () => {
    const rules = ignoreRules();
    for (const dep of ["next", "jose", "@expo-google-fonts/instrument-sans", "typescript"])
      expect(rules.some((rule) => matches(rule.name, dep)), dep).toBe(false);
  });

  it("ignores only semver-major updates of @types/node, so the typings follow the Node runtime (QM-162)", () => {
    const rules = ignoreRules().filter((rule) => matches(rule.name, NODE_TYPES));
    expect(rules.map((rule) => rule.name)).toEqual([NODE_TYPES]);
    const [rule] = rules;
    if (!rule) throw new Error("no @types/node rule");
    expect(rule.body).toContain(`update-types: ${MAJOR_ONLY}`);
    // Minor and patch bumps, and every security update, still open.
    expect(rule.body).not.toMatch(/semver-(minor|patch)|versions:/);
    // No other Node typings or tooling are caught by it.
    for (const dep of ["@types/react", "@types/nodemailer", "typescript"]) expect(matches(rule.name, dep), dep).toBe(false);
  });

  it("moves every github/codeql-action step together in one group (QM-162)", () => {
    const groups = actionGroups();
    const group = groups.find((g) => g.name === "codeql-action");
    if (!group) throw new Error("no codeql-action group");
    // No other group takes a codeql step away from it (actions-minor-patch takes only minor and patch).
    for (const other of groups.filter((g) => g !== group && g.name !== "actions-minor-patch"))
      expect(other.body, other.name).not.toContain("codeql-action");
    const patterns = JSON.parse(/^ {8}patterns: (\[.*\])$/m.exec(group.body)?.[1] ?? "[]") as string[];
    // init, analyze and any other step (upload-sarif, autobuild) match, and nothing else does.
    for (const step of ["init", "analyze", "upload-sarif", "autobuild"])
      expect(patterns.some((p) => matches(p, `github/codeql-action/${step}`)), step).toBe(true);
    expect(patterns.some((p) => matches(p, "github/codeql-action")), "the action itself").toBe(true);
    expect(patterns.some((p) => matches(p, "actions/checkout"))).toBe(false);
    // Every update type, majors included: PR 211 moved only init to v4 and broke CodeQL.
    expect(group.body).not.toContain("update-types");
    // Every step of the action used in any workflow is covered by the group.
    const dir = fileURLToPath(new URL("../../../../.github/workflows/", import.meta.url));
    const steps = readdirSync(dir)
      .filter((file) => /\.ya?ml$/.test(file))
      .flatMap((file) =>
        [...readFileSync(join(dir, file), "utf8").matchAll(/uses: (github\/codeql-action\/[\w-]+)@/g)].map((m) => m[1] ?? ""),
      );
    expect(steps.length).toBeGreaterThanOrEqual(2);
    for (const step of steps) expect(patterns.some((p) => matches(p, step)), step).toBe(true);
  });
});
