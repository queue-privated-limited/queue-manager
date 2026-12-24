import { afterEach, describe, expect, it, vi } from "vitest";
import { apiConfig, checkTargetUrl, config, runPassword } from "./env";

describe("the demo password and the Android suite's settings (QM-145)", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("refuses a demo password too short for the artifact scan to find", () => {
    vi.stubEnv("E2E_API_URL", "https://api.dev.shubham-yadav.in/api/v1");
    vi.stubEnv("E2E_DEMO_PASSWORD", "short7!");
    expect(() => apiConfig()).toThrow(/shorter than 8 characters/);
    vi.stubEnv("E2E_DEMO_PASSWORD", "");
    expect(() => apiConfig()).toThrow(/E2E_DEMO_PASSWORD is not set/);
  });

  it("needs no web URL for the Android suite, and checks the password, then the web URL, for the web suite", () => {
    vi.stubEnv("E2E_API_URL", "https://api.dev.shubham-yadav.in/api/v1");
    vi.stubEnv("E2E_BASE_URL", "");
    vi.stubEnv("E2E_DEMO_PASSWORD", "demo-secret");
    expect(apiConfig()).not.toHaveProperty("webUrl");
    expect(() => config()).toThrow(/E2E_BASE_URL/);
    vi.stubEnv("E2E_API_URL", "");
    expect(() => config()).toThrow(/E2E_BASE_URL/);
    vi.stubEnv("E2E_DEMO_PASSWORD", "");
    expect(() => config()).toThrow(/E2E_DEMO_PASSWORD/);
  });
});

describe("e2e targets (QM-142)", () => {
  it("accepts the dev hosts and localhost", () => {
    expect(checkTargetUrl("web", "https://app.dev.shubham-yadav.in/")).toBe("https://app.dev.shubham-yadav.in");
    expect(checkTargetUrl("api", "https://api.dev.shubham-yadav.in/api/v1")).toBe("https://api.dev.shubham-yadav.in/api/v1");
    expect(checkTargetUrl("web", "http://localhost:8081")).toBe("http://localhost:8081");
    expect(checkTargetUrl("api", "http://127.0.0.1:3000/api/v1")).toBe("http://127.0.0.1:3000/api/v1");
  });

  it("refuses production, look-alikes, plain http to dev, credentials in the URL and nothing", () => {
    for (const [kind, url] of [
      ["web", "https://queue-manager-web-q4co.onrender.com"],
      ["api", "https://queue-manager-api-q4co.onrender.com/api/v1"],
      ["web", "https://app.dev.shubham-yadav.in.evil.example"],
      ["web", "http://app.dev.shubham-yadav.in"],
      ["api", "https://app.dev.shubham-yadav.in/api/v1"],
      ["web", "https://user:pw@app.dev.shubham-yadav.in"],
      ["web", "not a url"],
      ["web", undefined],
    ] as const) {
      expect(() => checkTargetUrl(kind, url), String(url)).toThrow(/E2E_(BASE|API)_URL/);
    }
  });

  it("derives a different password per run that doesn't contain the demo password", () => {
    const a = runPassword("demo-secret", "100-1");
    expect(a).toBe(runPassword("demo-secret", "100-1"));
    expect(a).not.toBe(runPassword("demo-secret", "100-2"));
    expect(a).not.toBe(runPassword("other-secret", "100-1"));
    expect(a).not.toContain("demo-secret");
    expect(a.length).toBeGreaterThanOrEqual(12);
  });
});

describe("the suite's own visitor (QM-200)", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("signs in as a visitor only the suite uses, never the shared demo visitor", () => {
    vi.stubEnv("E2E_DEMO_PASSWORD", "demo-secret");
    vi.stubEnv("E2E_BASE_URL", "https://app.dev.shubham-yadav.in");
    vi.stubEnv("E2E_API_URL", "https://api.dev.shubham-yadav.in/api/v1");
    // Testers hold tickets on the shared demo visitor, so a journey that expects no other ticket
    // can't run as it: the dev seed gives the suite its own (apps/api/src/lib/dev/devClinics.ts).
    expect(config().visitorEmail).toBe("e2e-visitor@queue-manager-dev.example");
    expect(config().visitorEmail).not.toBe("visitor@queue-manager-dev.example");
  });
});
