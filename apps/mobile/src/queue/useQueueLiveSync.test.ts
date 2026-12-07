import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({
  AppState: { addEventListener: vi.fn() },
  Platform: { OS: "web" },
}));
vi.mock("../auth/AuthContext", () => ({ API_BASE_URL: "http://localhost/api/v1" }));

import { resolveLiveSyncStatus, streamFrameAction } from "./useQueueLiveSync";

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

// QM-67: a removed operator's stream ends with access.revoked.
describe("streamFrameAction", () => {
  it("refreshes on a queue update and stops on a revoked access", () => {
    expect(streamFrameAction('event: queue.updated\ndata: {"reason":"status"}')).toBe("refresh");
    expect(streamFrameAction('event: access.revoked\ndata: {"locationId":"loc_1"}')).toBe("accessLost");
  });

  it("ignores the connected and ping frames", () => {
    expect(streamFrameAction('event: connected\ndata: {"locationId":"loc_1"}')).toBeNull();
    expect(streamFrameAction('event: ping\ndata: {}')).toBeNull();
  });
});
