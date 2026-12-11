import { defineConfig } from "vitest/config";

// QM-142: `npm test` runs only these offline unit tests. The Playwright specs in tests/ reach dev
// and run only through `npm run e2e`.
export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
  },
});
