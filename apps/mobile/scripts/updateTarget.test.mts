import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { resolveUpdateTarget, type EasJson } from "./updateTarget.mjs";

const readJson = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../${name}`, import.meta.url), "utf8"));

const eas = readJson("eas.json") as EasJson;
const app = readJson("app.json") as {
  expo: {
    version: string;
    runtimeVersion: unknown;
    updates: { url: string; enabled: boolean; checkAutomatically: string; fallbackToCacheTimeout: number };
    extra: { eas: { projectId: string } };
  };
};

describe("resolveUpdateTarget", () => {
  it("takes each channel's API URL and EAS environment from its build profile", () => {
    expect(resolveUpdateTarget(eas, "dev")).toEqual({
      channel: "dev",
      profile: "dev",
      environment: "development",
      apiUrl: "https://api.dev.shubham-yadav.in/api/v1",
    });
    expect(resolveUpdateTarget(eas, "preview")).toMatchObject({ environment: "preview" });
    expect(resolveUpdateTarget(eas, "production")).toMatchObject({
      environment: "production",
      apiUrl: "https://queue-manager-api-q4co.onrender.com/api/v1",
    });
  });

  it("refuses a channel no build profile uses", () => {
    expect(() => resolveUpdateTarget(eas, "staging")).toThrow(/found 0/);
  });

  it("refuses a channel two profiles share, since the API URL would be ambiguous", () => {
    const shared: EasJson = {
      build: {
        preview: { channel: "x", env: { EXPO_PUBLIC_API_URL: "https://a.example/api/v1" } },
        production: { channel: "x", env: { EXPO_PUBLIC_API_URL: "https://b.example/api/v1" } },
      },
    };
    expect(() => resolveUpdateTarget(shared, "x")).toThrow(/found 2/);
  });

  it("refuses the development-client channel", () => {
    expect(() => resolveUpdateTarget(eas, "development")).toThrow(/dev server/);
  });

  it("refuses a profile without an https API URL", () => {
    const noUrl: EasJson = { build: { preview: { channel: "preview" } } };
    const http: EasJson = {
      build: { preview: { channel: "preview", env: { EXPO_PUBLIC_API_URL: "http://a.example/api/v1" } } },
    };
    expect(() => resolveUpdateTarget(noUrl, "preview")).toThrow(/EXPO_PUBLIC_API_URL/);
    expect(() => resolveUpdateTarget(http, "preview")).toThrow(/EXPO_PUBLIC_API_URL/);
  });
});

describe("update configuration (ADR-004)", () => {
  it("binds every build profile to the channel of the same name", () => {
    for (const [profile, config] of Object.entries(eas.build)) {
      expect(config.channel, profile).toBe(profile);
    }
  });

  it("only fetches updates from this project's EAS Update URL", () => {
    expect(app.expo.updates.url).toBe(`https://u.expo.dev/${app.expo.extra.eas.projectId}`);
    expect(app.expo.updates.enabled).toBe(true);
  });

  it("ties updates to the native code, so a native change never reaches an older build", () => {
    expect(app.expo.runtimeVersion).toEqual({ policy: "fingerprint" });
  });

  it("checks on launch but waits at most a few seconds before opening the current version", () => {
    expect(app.expo.updates.checkAutomatically).toBe("ON_LOAD");
    expect(app.expo.updates.fallbackToCacheTimeout).toBeGreaterThan(0);
    expect(app.expo.updates.fallbackToCacheTimeout).toBeLessThanOrEqual(3000);
  });
});
