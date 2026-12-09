import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { ApiErrorSchema, AppUpdateRequiredDetailsSchema } from "@qm/shared";
import { appUpdateRequired, isOlder, parseVersion, UPDATE_REQUIRED_MESSAGE, type AppVersionSettings } from "./appVersion";
import { proxy } from "../proxy";

const API = "http://localhost:3000/api/v1";
const WEB = "https://queue-manager-web.onrender.com";

function check(
  path: string,
  headers: Record<string, string>,
  settings: AppVersionSettings,
  method = "GET",
) {
  return appUpdateRequired({ method, pathname: `/api/v1${path}`, headers: new Headers(headers) }, settings);
}

const phone = (version: string) => ({ "X-App-Version": version, "X-App-Platform": "android" });

describe("parseVersion / isOlder", () => {
  it("reads X.Y.Z only", () => {
    expect(parseVersion("0.9.0")).toEqual([0, 9, 0]);
    expect(parseVersion(" 1.10.2 ")).toEqual([1, 10, 2]);
    for (const bad of [undefined, null, "", "1.2", "v1.2.3", "1.2.3-beta", "a.b.c", "1.2.3.4"]) {
      expect(parseVersion(bad)).toBeNull();
    }
  });

  it("compares numerically, part by part", () => {
    expect(isOlder([0, 9, 0], [0, 10, 0])).toBe(true);
    expect(isOlder([0, 10, 0], [0, 9, 9])).toBe(false);
    expect(isOlder([1, 0, 0], [1, 0, 0])).toBe(false);
    expect(isOlder([0, 9, 1], [1, 0, 0])).toBe(true);
  });
});

describe("appUpdateRequired (QM-116)", () => {
  it("does nothing while MIN_APP_VERSION is unset or blank", () => {
    expect(check("/queue/my", phone("0.0.1"), {})).toBeNull();
    expect(check("/queue/my", phone("0.0.1"), { minVersion: "  " })).toBeNull();
  });

  it("does nothing (and warns once) when MIN_APP_VERSION isn't X.Y.Z", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(check("/queue/my", phone("0.0.1"), { minVersion: "latest" })).toBeNull();
    expect(check("/queue/my", phone("0.0.1"), { minVersion: "latest" })).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it("refuses a phone app below the minimum with 426 APP_UPDATE_REQUIRED and where to update", async () => {
    const res = check("/queue/my", phone("0.8.9"), { minVersion: "0.9.0", updateUrl: "https://example.com/get-app" });
    expect(res?.status).toBe(426);
    expect(res?.headers.get("cache-control")).toBe("no-store");
    // QM-118: the app reads the link from the header, without reading the body.
    expect(res?.headers.get("x-app-update-url")).toBe("https://example.com/get-app");
    const body = ApiErrorSchema.parse(await res!.json());
    expect(body.error.code).toBe("APP_UPDATE_REQUIRED");
    expect(body.error.message).toBe(UPDATE_REQUIRED_MESSAGE);
    expect(AppUpdateRequiredDetailsSchema.parse(body.error.details)).toEqual({
      minVersion: "0.9.0",
      updateUrl: "https://example.com/get-app",
    });
  });

  it("refuses writes and iOS apps the same way", () => {
    expect(check("/queue/join", phone("0.8.0"), { minVersion: "0.9.0" }, "POST")?.status).toBe(426);
    const ios = { "X-App-Version": "0.8.0", "X-App-Platform": "ios" };
    expect(check("/queue/my", ios, { minVersion: "0.9.0" })?.status).toBe(426);
  });

  it("lets apps at or above the minimum through", () => {
    for (const version of ["0.9.0", "0.9.1", "0.10.0", "1.0.0"]) {
      expect(check("/queue/my", phone(version), { minVersion: "0.9.0" })).toBeNull();
    }
  });

  it("falls back to WEB_APP_URL, and passes on only http(s) links", async () => {
    const details = async (settings: AppVersionSettings) =>
      (await check("/queue/my", phone("0.1.0"), { minVersion: "0.9.0", ...settings })!.json()).error.details;
    expect(await details({ webAppUrl: WEB })).toEqual({ minVersion: "0.9.0", updateUrl: `${WEB}/` });
    expect(await details({ updateUrl: "javascript:alert(1)", webAppUrl: WEB })).toEqual({
      minVersion: "0.9.0",
      updateUrl: `${WEB}/`,
    });
    expect(await details({})).toEqual({ minVersion: "0.9.0" });
    expect(check("/queue/my", phone("0.1.0"), { minVersion: "0.9.0" })!.headers.has("x-app-update-url")).toBe(false);
  });

  describe("apps too old to report a version (before QM-116)", () => {
    it("keep working by default", () => {
      expect(check("/queue/my", {}, { minVersion: "0.9.0" })).toBeNull();
      // A version without a native platform, or garbage, counts as unreported.
      expect(check("/queue/my", { "X-App-Version": "0.1.0" }, { minVersion: "0.9.0" })).toBeNull();
      expect(check("/queue/my", { "X-App-Version": "old", "X-App-Platform": "android" }, { minVersion: "0.9.0" })).toBeNull();
    });

    it("are refused once the owner sets BLOCK_UNVERSIONED_APPS=true", () => {
      expect(check("/queue/my", {}, { minVersion: "0.9.0", blockUnversioned: "true" })?.status).toBe(426);
      expect(check("/queue/my", {}, { minVersion: "0.9.0", blockUnversioned: "TRUE " })?.status).toBe(426);
      expect(check("/queue/my", {}, { minVersion: "0.9.0", blockUnversioned: "false" })).toBeNull();
      // Without a minimum nothing is refused at all.
      expect(check("/queue/my", {}, { blockUnversioned: "true" })).toBeNull();
    });
  });

  it("never refuses a browser: the web app is always current", () => {
    const strict = { minVersion: "99.0.0", blockUnversioned: "true" };
    expect(check("/queue/my", { Origin: WEB }, strict)).toBeNull();
    // Even if a browser request somehow claimed an old phone version.
    expect(check("/queue/my", { Origin: WEB, ...phone("0.1.0") }, strict)).toBeNull();
    expect(check("/queue/my", { Origin: WEB }, strict, "OPTIONS")).toBeNull();
  });

  it("keeps health, refresh and logout open, so the wake-up ping, monitoring and the sign-in survive", () => {
    const strict = { minVersion: "99.0.0", blockUnversioned: "true" };
    for (const path of ["/health", "/health/ready", "/auth/refresh", "/auth/logout"]) {
      expect(check(path, phone("0.1.0"), strict, path.startsWith("/auth") ? "POST" : "GET")).toBeNull();
      expect(check(path, {}, strict, path.startsWith("/auth") ? "POST" : "GET")).toBeNull();
    }
    // Similar-looking paths are not open.
    expect(check("/healthy", phone("0.1.0"), strict)?.status).toBe(426);
    expect(check("/auth/login", phone("0.1.0"), strict, "POST")?.status).toBe(426);
    expect(check("/auth/me", phone("0.1.0"), strict)?.status).toBe(426);
  });
});

describe("proxy: minimum app version (QM-116)", () => {
  const saved = { ...process.env };
  beforeEach(() => {
    process.env.MIN_APP_VERSION = "0.9.0";
    process.env.CORS_ALLOWED_ORIGINS = WEB;
    delete process.env.BLOCK_UNVERSIONED_APPS;
    delete process.env.APP_UPDATE_URL;
    process.env.WEB_APP_URL = WEB;
  });
  afterEach(() => {
    process.env = { ...saved };
  });

  const request = (path: string, headers: Record<string, string> = {}, method = "GET") =>
    new NextRequest(`${API}${path}`, { method, headers });

  it("answers an outdated phone app with 426 before any route runs", async () => {
    const res = proxy(request("/queue/my", phone("0.8.0")));
    expect(res.status).toBe(426);
    expect((await res.json()).error.code).toBe("APP_UPDATE_REQUIRED");
  });

  it("passes a current phone app, an unversioned app and the web app through", () => {
    const cases: Record<string, string>[] = [phone("0.9.0"), {}, { Origin: WEB }];
    for (const headers of cases) {
      const res = proxy(request("/queue/my", headers));
      expect(res.status).toBe(200);
      expect(res.headers.get("x-middleware-next")).toBe("1");
    }
  });

  it("still sends CORS headers to the web app with the check on", () => {
    const res = proxy(request("/queue/my", { Origin: WEB }));
    expect(res.headers.get("access-control-allow-origin")).toBe(WEB);
  });

  it("reads the minimum from the environment on each request, so no code deploy is needed", () => {
    delete process.env.MIN_APP_VERSION;
    expect(proxy(request("/queue/my", phone("0.8.0"))).status).toBe(200);
    process.env.MIN_APP_VERSION = "0.8.0";
    expect(proxy(request("/queue/my", phone("0.8.0"))).status).toBe(200);
    process.env.MIN_APP_VERSION = "0.8.1";
    expect(proxy(request("/queue/my", phone("0.8.0"))).status).toBe(426);
  });

  it("keeps /health reachable for an outdated app", () => {
    process.env.BLOCK_UNVERSIONED_APPS = "true";
    expect(proxy(request("/health", phone("0.1.0"))).status).toBe(200);
    expect(proxy(request("/health")).status).toBe(200);
  });
});
