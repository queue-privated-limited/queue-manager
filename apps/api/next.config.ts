import type { NextConfig } from "next";
import { withSentryConfig } from "@sentry/nextjs/config";
import { sentryBuildOptions } from "./src/lib/observability/sentryBuild";

const nextConfig: NextConfig = {
  output: "standalone",
  transpilePackages: ["@qm/shared"],
  // The API serves no pages worth debugging in a browser, so no source map is ever public.
  productionBrowserSourceMaps: false,
};

export default withSentryConfig(nextConfig, sentryBuildOptions());
