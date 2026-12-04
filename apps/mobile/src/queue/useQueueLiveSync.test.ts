import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({
  AppState: { addEventListener: vi.fn() },
  Platform: { OS: "web" },
}));
vi.mock("../auth/AuthContext", () => ({ API_BASE_URL: "http://localhost/api/v1" }));

import { resolveLiveSyncStatus } from "./useQueueLiveSync";

describe("resolveLiveSyncStatus", () => {
  it("reports a dropped stream as reconnecting where streaming is supported (web)", () => {
    expect(resolveLiveSyncStatus("reconnecting", true)).toBe("reconnecting");
  });

  it("never reports reconnecting on runtimes that can only poll (native)", () => {
    expect(resolveLiveSyncStatus("reconnecting", false)).toBe("polling");
  });

  it("passes other states through unchanged", () => {
    for (const status of ["idle", "live", "polling"] as const) {
      expect(resolveLiveSyncStatus(status, false)).toBe(status);
      expect(resolveLiveSyncStatus(status, true)).toBe(status);
    }
  });
});
