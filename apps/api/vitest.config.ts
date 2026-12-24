import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Holds `after()` work so route tests can run it on demand (QM-70).
    setupFiles: ["./src/test/setup.ts"],
    // The global send budgets count every row in the database, which the database suites share, so on
    // the defaults other suites' rows could use one up and hold back a send a test expects (QM-230).
    // Only a budget's own test sets it.
    env: { OTP_CAP_GLOBAL_DAY: "1000000", TEXT_ALERT_CAP_GLOBAL_DAY: "1000000" },
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts", "scripts/**/*.ts"],
      exclude: ["src/test/**", "**/*.test.ts"],
      reporter: ["text-summary", "json-summary"],
      // Keeps CI's coverage table when a test fails.
      reportOnFailure: true,
      // QM-183: floors from the measured coverage with the database suites on (as in CI), each
      // rounded down to a whole percent with at least half a point to spare. They only go up:
      // raise one when a change lifts its coverage (docs/00-overview/SDLC-OPC-Playbook.md, Definition of Done).
      thresholds: {
        lines: 95,
        branches: 90,
        // Auth and sessions (incl. RBAC), queue and tokens, operators. Auth measures below the API's
        // total, so its floor holds auth itself from dropping; tests lifting it raise it.
        "src/lib/auth/**": { lines: 94, branches: 84 }, // CI (Linux, Postgres 17) measures 84.74% branches
        "src/lib/queue/**": { lines: 98, branches: 95 },
        "src/lib/operators/**": { lines: 98, branches: 93 },
      },
    },
  },
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
});
