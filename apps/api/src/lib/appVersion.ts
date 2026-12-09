import {
  APP_PLATFORM_HEADER,
  APP_UPDATE_REQUIRED_CODE,
  APP_UPDATE_URL_HEADER,
  APP_VERSION_HEADER,
  type AppUpdateRequiredDetails,
} from "@qm/shared";
import type { NextResponse } from "next/server";
import { apiError } from "./http";

/**
 * Minimum app version (QM-116, ADR-005). The phone app reports its version on every call; when the
 * owner sets MIN_APP_VERSION, an older phone app gets `426 APP_UPDATE_REQUIRED` and shows "Update
 * required" instead of failing in confusing ways.
 *
 * The reported version is a client claim, so it is used for this check only: it never grants or
 * denies access to anything else. Every rule below fails open (the request goes through) when the
 * setting is missing or the request isn't clearly from an outdated phone app.
 */

export const UPDATE_REQUIRED_MESSAGE =
  "This version of Queue Manager is no longer supported. Update the app to carry on.";

/** Platforms whose builds can be too old. The web app sends no platform: it is always current. */
const NATIVE_PLATFORMS = new Set(["android", "ios"]);

/**
 * Paths an outdated app can still use:
 * - /health: the app's wake-up ping and uptime monitoring;
 * - /auth/refresh and /auth/logout: keeping and ending a sign-in. Apps before QM-116 sign out on
 *   any refused refresh, so these stay open for every app and the sign-in survives the update.
 */
const ALWAYS_OPEN = [/^\/api\/v1\/health(\/|$)/, /^\/api\/v1\/auth\/(refresh|logout)\/?$/];

type Version = readonly [number, number, number];

/** "1.2.3" → [1, 2, 3]; anything else → null. */
export function parseVersion(raw: string | null | undefined): Version | null {
  const match = /^(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/.exec((raw ?? "").trim());
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

export function isOlder(version: Version, than: Version): boolean {
  const [major, minor, patch] = version;
  const [minMajor, minMinor, minPatch] = than;
  if (major !== minMajor) return major < minMajor;
  if (minor !== minMinor) return minor < minMinor;
  return patch < minPatch;
}

export interface AppVersionSettings {
  /** MIN_APP_VERSION. Unset or not X.Y.Z: the check is off. */
  minVersion?: string;
  /** BLOCK_UNVERSIONED_APPS=true: also refuse phone apps too old to report a version. */
  blockUnversioned?: string;
  /** APP_UPDATE_URL, else WEB_APP_URL: where "Get the latest version" leads. */
  updateUrl?: string;
  webAppUrl?: string;
}

export function appVersionSettingsFromEnv(env: NodeJS.ProcessEnv = process.env): AppVersionSettings {
  return {
    minVersion: env.MIN_APP_VERSION,
    blockUnversioned: env.BLOCK_UNVERSIONED_APPS,
    updateUrl: env.APP_UPDATE_URL,
    webAppUrl: env.WEB_APP_URL,
  };
}

let warnedInvalid: string | undefined;

/** An http(s) URL, or undefined. The app opens it, so nothing else is passed on. */
function safeUrl(raw: string | undefined): string | undefined {
  const value = raw?.trim();
  if (!value) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The `426` response for a request from a phone app below the minimum version, or null to let it
 * through. Requests with an Origin header come from a browser (the web app, always current) and
 * are never refused.
 */
export function appUpdateRequired(
  request: { method: string; pathname: string; headers: Headers },
  settings: AppVersionSettings,
): NextResponse | null {
  const rawMin = settings.minVersion?.trim();
  if (!rawMin) return null;
  const min = parseVersion(rawMin);
  if (!min) {
    if (warnedInvalid !== rawMin) {
      warnedInvalid = rawMin;
      console.warn(`[app-version] MIN_APP_VERSION "${rawMin}" is not X.Y.Z; the minimum version check is off`);
    }
    return null;
  }

  if (request.method === "OPTIONS") return null;
  if (ALWAYS_OPEN.some((path) => path.test(request.pathname))) return null;
  if (request.headers.has("origin")) return null;

  const platform = request.headers.get(APP_PLATFORM_HEADER)?.trim().toLowerCase();
  const version = parseVersion(request.headers.get(APP_VERSION_HEADER));
  const reported = version !== null && platform !== undefined && NATIVE_PLATFORMS.has(platform);

  if (reported) {
    if (!isOlder(version, min)) return null;
  } else if (settings.blockUnversioned?.trim().toLowerCase() !== "true") {
    return null;
  }

  const updateUrl = safeUrl(settings.updateUrl) ?? safeUrl(settings.webAppUrl);
  const details: AppUpdateRequiredDetails = { minVersion: min.join("."), ...(updateUrl ? { updateUrl } : {}) };
  const response = apiError(426, APP_UPDATE_REQUIRED_CODE, UPDATE_REQUIRED_MESSAGE, details);
  response.headers.set("Cache-Control", "no-store");
  // The app reads the link from here, so it never has to read the body to show the screen (QM-118).
  if (updateUrl) response.headers.set(APP_UPDATE_URL_HEADER, updateUrl);
  return response;
}
