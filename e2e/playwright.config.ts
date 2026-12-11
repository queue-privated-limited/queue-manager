import { randomBytes } from "node:crypto";
import { defineConfig, devices } from "@playwright/test";

/**
 * QM-142: the web app's end-to-end suite, run against dev after every dev deploy (e2e-dev.yml) or
 * locally with `npm run e2e` (see e2e/README.md). The specs share the dev API, so they run one at a
 * time, in file order.
 *
 * Artifacts are public in CI (QM-143): traces and videos stay off (a trace records every fill()
 * value and the network's tokens), screenshots are taken only on failure (password inputs show
 * dots), and src/scanArtifactsCli.ts checks every file before anything is uploaded.
 */
// One id for the whole run, set before the workers start so they all see it.
process.env.E2E_RUN_ID ||= `local-${randomBytes(4).toString("hex")}`;
// No page snapshot in a failed test's error-context.md: it reads back every field's value, a
// typed password included (found by scan-artifacts while building this suite).
process.env.PLAYWRIGHT_NO_COPY_PROMPT = "1";

export default defineConfig({
  testDir: "./tests",
  outputDir: "./test-results",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: Boolean(process.env.CI),
  timeout: 120_000,
  expect: { timeout: 20_000 },
  // QM-181: on CI Playwright would put the checked-out commit's message (and a pull request's
  // diff) into the report's metadata; a commit message quoting a credentialed postgres URL failed
  // the artifact scan. The run's commit is in the workflow log instead.
  captureGitInfo: { commit: false, diff: false },
  globalSetup: "./src/globalSetup.ts",
  globalTeardown: "./src/globalTeardown.ts",
  // The redacting reporter must come before the HTML reporter (src/redactingReporter.ts).
  reporter: [["./src/redactingReporter.ts"], ["list"], ["html", { outputFolder: "playwright-report", open: "never" }]],
  use: {
    baseURL: process.env.E2E_BASE_URL,
    trace: "off",
    video: "off",
    screenshot: "only-on-failure",
    // The free dev API may be waking up.
    navigationTimeout: 90_000,
    actionTimeout: 30_000,
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
