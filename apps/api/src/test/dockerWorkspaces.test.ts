import { existsSync, readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * QM-142 (code review): `npm ci` installs from the root lockfile, which lists every workspace. The
 * Docker images copy each workspace's package.json before `npm ci`, so a new workspace (such as
 * e2e/) that isn't copied would break the image build, which the gate doesn't run.
 */
const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const patterns: string[] = JSON.parse(readFileSync(`${ROOT}package.json`, "utf8")).workspaces;
const workspaces = patterns
  .flatMap((pattern) =>
    pattern.endsWith("/*")
      ? readdirSync(`${ROOT}${pattern.slice(0, -2)}`, { withFileTypes: true })
          .filter((entry) => entry.isDirectory())
          .map((entry) => `${pattern.slice(0, -2)}/${entry.name}`)
      : [pattern],
  )
  .filter((dir) => existsSync(`${ROOT}${dir}/package.json`))
  .sort();

describe("Docker images copy every workspace's package.json before npm ci (QM-142)", () => {
  it("finds the workspaces, e2e included", () => {
    expect(workspaces).toContain("e2e");
    expect(workspaces).toContain("apps/api");
  });

  for (const dockerfile of ["apps/api/Dockerfile", "apps/mobile/Dockerfile"]) {
    it(dockerfile, () => {
      const text = readFileSync(`${ROOT}${dockerfile}`, "utf8");
      const beforeInstall = text.slice(0, text.indexOf("RUN npm ci"));
      for (const dir of workspaces) expect(beforeInstall, dir).toContain(`COPY ${dir}/package.json ${dir}/package.json`);
    });
  }
});
