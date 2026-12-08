import path from "node:path";
import type { SentryBuildOptions } from "@sentry/nextjs/config";

const ANNOUNCED = "QM_SENTRY_BUILD_ANNOUNCED";

/**
 * Build-time Sentry settings (QM-105): `next build` uploads the server source maps, so a stack
 * trace in Sentry shows the TypeScript file and line instead of a minified chunk.
 *
 * The upload runs only when SENTRY_AUTH_TOKEN is set at build time (the Render image build, see
 * apps/api/Dockerfile). Without it (CI, local builds) the build is the same, minus the upload.
 * Organization, project and host come from SENTRY_ORG, SENTRY_PROJECT and SENTRY_URL, which the
 * Dockerfile sets.
 *
 * Writes to the env it is given (process.env by default): SENTRY_CLI_NO_TELEMETRY when uploading,
 * and a marker so the summary line is printed once per build.
 */
export function sentryBuildOptions(env: Record<string, string | undefined> = process.env): SentryBuildOptions {
  const authToken = env.SENTRY_AUTH_TOKEN?.trim() || undefined;
  const org = env.SENTRY_ORG?.trim() || undefined;
  const project = env.SENTRY_PROJECT?.trim() || undefined;
  const sentryUrl = env.SENTRY_URL?.trim() || undefined;
  // The same value the running API reports as its release (sentry.ts), so the two always match.
  const release = env.RENDER_GIT_COMMIT?.trim() || undefined;
  const upload = Boolean(authToken && org && project);

  // The upload runs through the Sentry CLI library, which reports its own errors unless told not to.
  if (upload) env.SENTRY_CLI_NO_TELEMETRY = "1";

  // Next.js loads its config in several processes during one build; say this once.
  if (!env[ANNOUNCED]) {
    env[ANNOUNCED] = "1";
    console.log(uploadSummary({ authToken, org, project, sentryUrl, release }));
  }

  return {
    org,
    project,
    sentryUrl,
    authToken,
    // Nothing about our builds is reported to Sentry (the build plugin's half; the CLI's is above).
    telemetry: false,
    // Only the server bundles: the API has no browser code that reports to Sentry.
    sourcemaps: { upload, assets: [path.resolve(".next", "server")] },
    // The step after compiling only creates the release and uploads, so it runs only for an upload.
    // The bundles get their debug IDs from Turbopack either way.
    useRunAfterProductionCompileHook: upload,
    release: {
      name: upload ? release : undefined,
      create: upload && Boolean(release),
      // The image is built without a git checkout, so there are no commits to attach.
      setCommits: false,
    },
    // Errors only, no tracing (sentry.ts), so no library is rewritten at build time to emit spans.
    buildTimeInstrumentation: false,
    // The API has no browser SDK, so there is no route list to put into client bundles.
    routeManifestInjection: false,
    // A failed upload must not block a deploy: it costs readable stack traces, nothing else. The
    // plugin already carries on after a failed upload; this also covers the steps around it that
    // would stop the build, and puts the reason on one line.
    errorHandler: (error: Error) => {
      console.warn(`[sentry] Source map upload failed, continuing the build without it: ${error.message}`);
    },
  };
}

function uploadSummary(o: { authToken?: string; org?: string; project?: string; sentryUrl?: string; release?: string }) {
  if (!o.authToken) return "[sentry] SENTRY_AUTH_TOKEN is not set: building without uploading source maps.";
  if (!o.org || !o.project) {
    return "[sentry] SENTRY_ORG or SENTRY_PROJECT is not set: building without uploading source maps.";
  }
  const release = o.release ? `release ${o.release}` : "no release (RENDER_GIT_COMMIT is not set)";
  return `[sentry] Uploading source maps to ${o.org}/${o.project} at ${o.sentryUrl ?? "https://sentry.io"}, ${release}.`;
}
