import path from "node:path";
import type { NextConfig } from "next";
import { withSentryConfig } from "@sentry/nextjs/config";
import { BUNDLED_MIGRATIONS_ENV, encodeMigrationNames, readMigrationNames } from "./src/lib/health/bundledMigrations";
import { sentryBuildOptions } from "./src/lib/observability/sentryBuild";

const nextConfig: NextConfig = {
  output: "standalone",
  transpilePackages: ["@qm/shared"],
  // The API serves no pages worth debugging in a browser, so no source map is ever public.
  productionBrowserSourceMaps: false,
  // QM-106: the migrations this build ships with, written into the server bundle so /health/ready
  // can tell when the database is behind the code. The standalone image has no prisma/ folder.
  // Next.js runs from apps/api, as the Sentry upload path in sentryBuild.ts also assumes.
  env: {
    [BUNDLED_MIGRATIONS_ENV]: encodeMigrationNames(readMigrationNames(path.resolve("prisma", "migrations"))),
  },
};

export default withSentryConfig(nextConfig, sentryBuildOptions());
