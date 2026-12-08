import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { withSentryConfig } from "@sentry/nextjs/config";
import type { NextConfig } from "next";
import { sentryBuildOptions } from "./sentryBuild";

const TARGET = { SENTRY_ORG: "an-org", SENTRY_PROJECT: "a-project", SENTRY_URL: "https://de.sentry.io" };
const TOKEN = "an-upload-token";

// QM-105: source maps are uploaded only by a build that holds the token; every other build is unchanged.
describe("sentryBuildOptions", () => {
  afterEach(() => vi.restoreAllMocks());

  it("skips the upload without a token, and says so once without failing", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const env: Record<string, string | undefined> = { ...TARGET, RENDER_GIT_COMMIT: "abc123" };

    const options = sentryBuildOptions(env);
    sentryBuildOptions(env); // Next.js loads the config more than once in a build

    expect(options.authToken).toBeUndefined();
    expect(options.sourcemaps).toMatchObject({ upload: false });
    expect(options.useRunAfterProductionCompileHook).toBe(false);
    expect(options.release).toMatchObject({ name: undefined, create: false });
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith("[sentry] SENTRY_AUTH_TOKEN is not set: building without uploading source maps.");
  });

  it("uploads the server bundles to the configured project, under the deployed commit", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    const options = sentryBuildOptions({ ...TARGET, SENTRY_AUTH_TOKEN: ` ${TOKEN}\n`, RENDER_GIT_COMMIT: "abc123" });

    expect(options).toMatchObject({ org: "an-org", project: "a-project", sentryUrl: "https://de.sentry.io", authToken: TOKEN });
    expect(options.sourcemaps).toEqual({ upload: true, assets: [path.resolve(".next", "server")] });
    expect(options.useRunAfterProductionCompileHook).toBe(true);
    expect(options.release).toEqual({ name: "abc123", create: true, setCommits: false });
    expect(log).toHaveBeenCalledWith(
      "[sentry] Uploading source maps to an-org/a-project at https://de.sentry.io, release abc123.",
    );
  });

  it("treats a blank token file as no token", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const options = sentryBuildOptions({ ...TARGET, SENTRY_AUTH_TOKEN: " \n" });
    expect(options.authToken).toBeUndefined();
    expect(options.sourcemaps).toMatchObject({ upload: false });
    expect(log).toHaveBeenCalledWith("[sentry] SENTRY_AUTH_TOKEN is not set: building without uploading source maps.");
  });

  it("turns the Sentry CLI's own telemetry off for an upload", () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const env: Record<string, string | undefined> = { ...TARGET, SENTRY_AUTH_TOKEN: TOKEN };
    sentryBuildOptions(env);
    expect(env.SENTRY_CLI_NO_TELEMETRY).toBe("1");
  });

  it("never prints the token", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    sentryBuildOptions({ ...TARGET, SENTRY_AUTH_TOKEN: TOKEN });
    expect(log.mock.calls.flat().join(" ")).not.toContain(TOKEN);
  });

  it("uploads without a release when the commit is unknown", () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const options = sentryBuildOptions({ ...TARGET, SENTRY_AUTH_TOKEN: TOKEN });
    expect(options.sourcemaps).toMatchObject({ upload: true });
    expect(options.release).toEqual({ name: undefined, create: false, setCommits: false });
  });

  it("skips the upload when the token has no organization or project to go to", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const options = sentryBuildOptions({ SENTRY_AUTH_TOKEN: TOKEN, SENTRY_ORG: "an-org" });
    expect(options.sourcemaps).toMatchObject({ upload: false });
    expect(options.useRunAfterProductionCompileHook).toBe(false);
    expect(log).toHaveBeenCalledWith("[sentry] SENTRY_ORG or SENTRY_PROJECT is not set: building without uploading source maps.");
  });

  it("adds nothing beyond the upload: no build telemetry, no tracing instrumentation, no tunnel", () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const options = sentryBuildOptions({ ...TARGET, SENTRY_AUTH_TOKEN: TOKEN });
    expect(options).toMatchObject({ telemetry: false, buildTimeInstrumentation: false, routeManifestInjection: false });
    expect(options.tunnelRoute).toBeUndefined();
  });

  it("lets the build go on when the upload fails", () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const options = sentryBuildOptions({ ...TARGET, SENTRY_AUTH_TOKEN: TOKEN });
    expect(() => options.errorHandler?.(new Error("401 Unauthorized"))).not.toThrow();
    expect(warn).toHaveBeenCalledWith("[sentry] Source map upload failed, continuing the build without it: 401 Unauthorized");
  });
});

// What the SDK's wrapper does to the Next.js config with these options, so an SDK upgrade that
// starts adding something (a header, a rewrite, public source maps) fails here.
describe("withSentryConfig with these options", () => {
  const base = (): NextConfig => ({ output: "standalone", productionBrowserSourceMaps: false });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  function wrapped(env: Record<string, string | undefined>) {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.stubEnv("TURBOPACK", "1"); // how `next build` tells the SDK which bundler is running
    return withSentryConfig(base(), sentryBuildOptions(env)) as NextConfig;
  }

  it("without a token: debug IDs, and no step after compiling", () => {
    const config = wrapped({ ...TARGET });
    expect(config.turbopack).toMatchObject({ debugIds: true });
    expect(config.compiler?.runAfterProductionCompile).toBeUndefined();
  });

  it("with a token: debug IDs, and the upload step after compiling", () => {
    const config = wrapped({ ...TARGET, SENTRY_AUTH_TOKEN: TOKEN });
    expect(config.turbopack).toMatchObject({ debugIds: true });
    expect(config.compiler?.runAfterProductionCompile).toBeTypeOf("function");
  });

  it.each([{}, { SENTRY_AUTH_TOKEN: TOKEN }])("adds no header, rewrite or public source map (%o)", (extra) => {
    const config = wrapped({ ...TARGET, ...extra });
    expect(config.headers).toBeUndefined();
    expect(config.rewrites).toBeUndefined();
    expect(config.productionBrowserSourceMaps).toBe(false);
    expect(config.output).toBe("standalone");
  });
});
