import { describe, expect, it } from "vitest";
import config from "../playwright.config";

describe("Playwright config (QM-181)", () => {
  it("keeps the checked-out commit's message and diff out of the report", () => {
    // On CI, Playwright 1.66 puts the commit's message (and, for a pull request, a diff) into
    // report.json's metadata by default; a commit message quoting a credentialed postgres URL
    // failed the artifact scan.
    expect(config.captureGitInfo).toEqual({ commit: false, diff: false });
  });
});
