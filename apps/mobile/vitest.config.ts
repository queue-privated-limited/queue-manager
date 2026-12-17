import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    coverage: {
      provider: "v8",
      include: ["app/**/*.{ts,tsx}", "src/**/*.{ts,tsx}", "scripts/**/*.mts"],
      exclude: ["**/*.test.{ts,tsx,mts}"],
      reporter: ["text-summary", "json-summary"],
      // Keeps CI's coverage table when a test fails.
      reportOnFailure: true,
      // QM-183: floors from the measured coverage, rounded down to a whole percent with at least
      // half a point to spare. They only go up (docs/00-overview/SDLC-OPC-Playbook.md, Definition of Done).
      thresholds: { lines: 40, branches: 43 },
    },
  },
});
