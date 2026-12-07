import { afterEach, describe, expect, it, vi } from "vitest";
import { createApiFetch } from "./apiFetch";
import { createServerWakeStore, pingServer } from "./serverWake";

const BASE = "https://api.test/api/v1";

describe("server wake-up (QM-70)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("notifies subscribers only when the state changes", () => {
    const store = createServerWakeStore();
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);

    store.set(false);
    expect(listener).not.toHaveBeenCalled();
    store.set(true);
    store.set(true);
    expect(store.isWaking()).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    store.set(false);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("pings /health and reports whether the server answered", async () => {
    const up = vi.fn(async () => new Response("{}", { status: 200 }));
    expect(await pingServer(up, BASE)).toBe(true);
    expect(up).toHaveBeenCalledWith(`${BASE}/health`);

    expect(await pingServer(async () => new Response("", { status: 503 }), BASE)).toBe(false);
    expect(await pingServer(async () => Promise.reject(new TypeError("Network request failed")), BASE)).toBe(false);
  });

  it("shows the waking state while the launch ping waits on a cold server, then clears it", async () => {
    vi.useFakeTimers();
    const store = createServerWakeStore();
    let wake: (res: Response) => void = () => undefined;
    const apiFetch = createApiFetch({
      fetchImpl: () => new Promise<Response>((resolve) => (wake = resolve)),
      onSlowChange: store.set,
    });

    const ping = pingServer(apiFetch, BASE);
    await vi.advanceTimersByTimeAsync(3_999);
    expect(store.isWaking()).toBe(false); // a warm server answers well before this
    await vi.advanceTimersByTimeAsync(1);
    expect(store.isWaking()).toBe(true);

    wake(new Response("{}", { status: 200 }));
    expect(await ping).toBe(true);
    expect(store.isWaking()).toBe(false);
  });
});
