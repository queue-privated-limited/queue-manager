/**
 * What an over-the-air update for one EAS channel must be built with (QM-71, ADR-004).
 *
 * `eas update` does not read a build profile's `env` from eas.json, so an update bundled without
 * help would fall back to the localhost API URL in src/api/config.ts and break every phone on that
 * channel. The Mobile EAS Update workflow calls this to take the API URL from the build profile
 * whose `channel` it publishes to, so the update talks to the same API as the installed build.
 *
 * CLI: `node scripts/updateTarget.mts <channel>` prints `profile=`, `environment=` and `api_url=`
 * lines (GitHub step-output format).
 */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export interface EasBuildProfile {
  channel?: string;
  env?: Record<string, string>;
}

export interface EasJson {
  build: Record<string, EasBuildProfile>;
}

export type EasEnvironment = "development" | "preview" | "production";

export interface UpdateTarget {
  channel: string;
  profile: string;
  environment: EasEnvironment;
  apiUrl: string;
}

/** EAS environment passed to `eas update --environment` (required from SDK 55) for each profile. */
const ENVIRONMENT_BY_PROFILE: Record<string, EasEnvironment> = {
  dev: "development",
  preview: "preview",
  production: "production",
};

export function resolveUpdateTarget(eas: EasJson, channel: string): UpdateTarget {
  const profiles = Object.entries(eas.build).filter(([, p]) => p.channel === channel);
  if (profiles.length !== 1) {
    throw new Error(
      `Expected exactly one build profile with channel "${channel}" in eas.json, found ${profiles.length}.`,
    );
  }
  const [profile, config] = profiles[0]!;
  const environment = ENVIRONMENT_BY_PROFILE[profile];
  if (!environment) {
    throw new Error(
      `Build profile "${profile}" does not take over-the-air updates (a development build loads its code from the dev server).`,
    );
  }
  const apiUrl = config.env?.EXPO_PUBLIC_API_URL;
  if (!apiUrl || !/^https:\/\/[^/\s]+\/\S*$/.test(apiUrl)) {
    throw new Error(`Build profile "${profile}" has no https EXPO_PUBLIC_API_URL in eas.json.`);
  }
  return { channel, profile, environment, apiUrl };
}

function main(argv: string[]): void {
  const channel = argv[2];
  if (!channel) throw new Error("Usage: node scripts/updateTarget.mts <channel>");
  const easPath = new URL("../eas.json", import.meta.url);
  const target = resolveUpdateTarget(JSON.parse(readFileSync(easPath, "utf8")) as EasJson, channel);
  process.stdout.write(
    `profile=${target.profile}\nenvironment=${target.environment}\napi_url=${target.apiUrl}\n`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv);
}
