import { defineConfig } from "vitest/config";

// QM-142: `npm test` runs only these offline unit tests. The Playwright specs in tests/ reach dev
// and run only through `npm run e2e`.
export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: ["**/*.test.ts"],
      reporter: ["text-summary", "json-summary"],
      // Keeps CI's coverage table when a test fails.
      reportOnFailure: true,
      // QM-183: floors from the measured coverage, rounded down to a whole percent with at least
      // half a point to spare. They only go up (docs/00-overview/SDLC-OPC-Playbook.md, Definition of Done).
      thresholds: { lines: 68, branches: 65 },
    },
  },
});
