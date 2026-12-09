import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLINIC_LIST_REFRESH_GAP_MS, clinicListRereadRequests, createClinicListRefresher } from "./clinicListRefresh";

const LIST_LIMIT_PER_MINUTE = 600; // apps/api/src/app/api/v1/locations/route.ts (QM-86)

describe("createClinicListRefresher (QM-102)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-09T10:00:00Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("re-reads at once for an update after a quiet spell", async () => {
    const reread = vi.fn(async () => {});
    const refresher = createClinicListRefresher(reread);
    await refresher.afterQueueUpdate();
    expect(reread).toHaveBeenCalledTimes(1);
    refresher.stop();
  });

  it("folds a burst of updates into one re-read now and one when the gap has passed", async () => {
    const reread = vi.fn(async () => {});
    const refresher = createClinicListRefresher(reread);
    for (let i = 0; i < 20; i += 1) {
      await refresher.afterQueueUpdate();
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(reread).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(CLINIC_LIST_REFRESH_GAP_MS);
    // The last update of the burst is still reflected, a few seconds later.
    expect(reread).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(CLINIC_LIST_REFRESH_GAP_MS * 3);
    expect(reread).toHaveBeenCalledTimes(2);
    refresher.stop();
  });

  it("shows a clinic closing within the gap, however busy the queue", async () => {
    const reread = vi.fn(async () => {});
    const refresher = createClinicListRefresher(reread);
    await refresher.afterQueueUpdate();
    await vi.advanceTimersByTimeAsync(1_000);
    // The clinic closes now; its update lands just after a re-read.
    await refresher.afterQueueUpdate();
    await vi.advanceTimersByTimeAsync(CLINIC_LIST_REFRESH_GAP_MS - 1_000);
    expect(reread).toHaveBeenCalledTimes(2);
    expect(CLINIC_LIST_REFRESH_GAP_MS).toBeLessThanOrEqual(15_000);
    refresher.stop();
  });

  it("keeps 100 phones behind one address under the list's limit in a constantly moving queue", async () => {
    const reread = vi.fn(async () => {});
    const refresher = createClinicListRefresher(reread);
    // An update every second for ten minutes.
    const perMinute: number[] = [];
    for (let minute = 0; minute < 10; minute += 1) {
      const before = reread.mock.calls.length;
      for (let second = 0; second < 60; second += 1) {
        void refresher.afterQueueUpdate();
        await vi.advanceTimersByTimeAsync(1_000);
      }
      perMinute.push(reread.mock.calls.length - before);
    }
    const worst = Math.max(...perMinute);
    // Leaves room for first loads and searches from the same address.
    expect(worst * 100).toBeLessThan(LIST_LIMIT_PER_MINUTE);
    refresher.stop();
  });

  it("waits a gap per request when the list on screen takes several pages to re-read", async () => {
    const reread = vi.fn(async () => {});
    const shown = { rows: new Array(250).fill({}) };
    const refresher = createClinicListRefresher(reread, () => clinicListRereadRequests(shown));
    for (let second = 0; second < 60; second += 1) {
      void refresher.afterQueueUpdate();
      await vi.advanceTimersByTimeAsync(1_000);
    }
    // 3 requests per re-read, one re-read per 45 s: at most 6 requests a minute, 4 on average.
    expect(reread).toHaveBeenCalledTimes(2);
    refresher.stop();
  });

  it("counts the requests a re-read sends", () => {
    expect(clinicListRereadRequests({ rows: [] })).toBe(1);
    expect(clinicListRereadRequests({ rows: new Array(20).fill({}) })).toBe(1);
    expect(clinicListRereadRequests({ rows: new Array(100).fill({}) })).toBe(1);
    expect(clinicListRereadRequests({ rows: new Array(250).fill({}) })).toBe(3);
    expect(clinicListRereadRequests({ rows: new Array(250).fill({}), unpaged: true })).toBe(1);
  });

  it("re-reads at once for the visitor's own join or leave, and counts it toward the gap", async () => {
    const reread = vi.fn(async () => {});
    const refresher = createClinicListRefresher(reread);
    await refresher.afterQueueUpdate();
    await refresher.now();
    expect(reread).toHaveBeenCalledTimes(2);
    await refresher.afterQueueUpdate();
    expect(reread).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(CLINIC_LIST_REFRESH_GAP_MS);
    expect(reread).toHaveBeenCalledTimes(3);
    refresher.stop();
  });

  it("drops a waiting re-read that the visitor's own re-read already covers", async () => {
    const reread = vi.fn(async () => {});
    const refresher = createClinicListRefresher(reread);
    await refresher.afterQueueUpdate();
    await refresher.afterQueueUpdate(); // waits for the gap
    await vi.advanceTimersByTimeAsync(CLINIC_LIST_REFRESH_GAP_MS - 1);
    await refresher.now();
    expect(reread).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(CLINIC_LIST_REFRESH_GAP_MS * 2);
    expect(reread).toHaveBeenCalledTimes(2);
    refresher.stop();
  });

  it("runs nothing after it is stopped", async () => {
    const reread = vi.fn(async () => {});
    const refresher = createClinicListRefresher(reread);
    await refresher.afterQueueUpdate();
    await refresher.afterQueueUpdate();
    refresher.stop();
    await vi.advanceTimersByTimeAsync(CLINIC_LIST_REFRESH_GAP_MS * 2);
    expect(reread).toHaveBeenCalledTimes(1);
  });
});
