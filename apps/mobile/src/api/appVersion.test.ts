import { describe, expect, it, vi } from "vitest";
import {
  appVersionHeaders,
  createUpdateRequiredStore,
  readUpdateRequired,
  safeUpdateUrl,
  tryAgain,
  withAppVersion,
  type OverTheAirUpdates,
} from "./appVersion";
import { createApiFetch } from "./apiFetch";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const updateRequiredBody = (details: unknown = { minVersion: "0.9.0", updateUrl: "https://example.com/app" }) => ({
  error: { code: "APP_UPDATE_REQUIRED", message: "This version of Queue Manager is no longer supported.", details },
});

// QM-116
describe("appVersionHeaders", () => {
  it("sends the app version and platform from the phone app", () => {
    expect(appVersionHeaders("android", "0.9.0")).toEqual({ "X-App-Version": "0.9.0", "X-App-Platform": "android" });
    expect(appVersionHeaders("ios", " 1.0.0 ")).toEqual({ "X-App-Version": "1.0.0", "X-App-Platform": "ios" });
  });

  it("sends nothing from the web app, or when the version is unknown", () => {
    expect(appVersionHeaders("web", "0.9.0")).toBeNull();
    expect(appVersionHeaders("android", undefined)).toBeNull();
    expect(appVersionHeaders("android", "")).toBeNull();
  });
});

describe("readUpdateRequired", () => {
  it("reads the API's 426 APP_UPDATE_REQUIRED answer and its link, leaving the body unread", async () => {
    const res = json(426, updateRequiredBody());
    expect(await readUpdateRequired(res)).toEqual({ updateUrl: "https://example.com/app" });
    expect(res.bodyUsed).toBe(false);
  });

  it("works without a link, and drops a link that isn't http(s)", async () => {
    expect(await readUpdateRequired(json(426, updateRequiredBody({ minVersion: "0.9.0" })))).toEqual({ updateUrl: null });
    expect(
      await readUpdateRequired(json(426, updateRequiredBody({ minVersion: "0.9.0", updateUrl: "javascript:alert(1)" }))),
    ).toEqual({ updateUrl: null });
  });

  it("ignores every other answer", async () => {
    expect(await readUpdateRequired(json(200, { ok: true }))).toBeNull();
    expect(await readUpdateRequired(json(401, { error: { code: "UNAUTHORIZED", message: "x" } }))).toBeNull();
    expect(await readUpdateRequired(json(426, { error: { code: "SOMETHING_ELSE", message: "x" } }))).toBeNull();
    expect(await readUpdateRequired(new Response("not json", { status: 426 }))).toBeNull();
  });
});

describe("safeUpdateUrl", () => {
  it("accepts http(s) only", () => {
    expect(safeUpdateUrl("https://example.com/app")).toBe("https://example.com/app");
    expect(safeUpdateUrl("intent://x")).toBeNull();
    expect(safeUpdateUrl("not a url")).toBeNull();
    expect(safeUpdateUrl(42)).toBeNull();
  });
});

describe("createUpdateRequiredStore", () => {
  it("notifies once for repeated answers, so the screen can't loop, and clears for Try again", () => {
    const store = createUpdateRequiredStore();
    const listener = vi.fn();
    store.subscribe(listener);
    store.set({ updateUrl: "https://a.example/" });
    store.set({ updateUrl: "https://b.example/" });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.get()).toEqual({ updateUrl: "https://a.example/" });
    expect(store.clearedCount()).toBe(0);
    store.clear();
    store.clear();
    expect(listener).toHaveBeenCalledTimes(2);
    expect(store.get()).toBeNull();
    // Counted once per close, so the screens reload once.
    expect(store.clearedCount()).toBe(1);
  });
});

describe("withAppVersion", () => {
  it("adds the headers to every request, keeping the caller's own", async () => {
    const fetchImpl = vi.fn(async (_input: string, _init?: RequestInit) => json(200, {}));
    const wrapped = withAppVersion(fetchImpl, {
      headers: { "X-App-Version": "0.9.0", "X-App-Platform": "android" },
      onUpdateRequired: vi.fn(),
    });
    await wrapped("https://api.example/x", { headers: new Headers({ Authorization: "Bearer t" }) });
    await wrapped("https://api.example/y", { method: "POST", headers: { "Content-Type": "application/json" } });
    await wrapped("https://api.example/z");
    const sent = fetchImpl.mock.calls.map(([, init]) => new Headers(init?.headers));
    for (const headers of sent) {
      expect(headers.get("X-App-Version")).toBe("0.9.0");
      expect(headers.get("X-App-Platform")).toBe("android");
    }
    expect(sent[0]?.get("Authorization")).toBe("Bearer t");
    expect(sent[1]?.get("Content-Type")).toBe("application/json");
    expect(fetchImpl.mock.calls[1]?.[1]?.method).toBe("POST");
  });

  it("adds nothing on web", async () => {
    const fetchImpl = vi.fn(async (_input: string, _init?: RequestInit) => json(200, {}));
    const init = { headers: { "Content-Type": "application/json" } };
    await withAppVersion(fetchImpl, { headers: null, onUpdateRequired: vi.fn() })("https://api.example/x", init);
    expect(fetchImpl.mock.calls[0]?.[1]).toBe(init);
  });

  it("reports a 426 from any call and still hands the response to the caller", async () => {
    const onUpdateRequired = vi.fn();
    const wrapped = withAppVersion(async () => json(426, updateRequiredBody()), { headers: null, onUpdateRequired });
    const res = await wrapped("https://api.example/queue/join", { method: "POST" });
    expect(res.status).toBe(426);
    expect((await res.json()).error.code).toBe("APP_UPDATE_REQUIRED");
    expect(onUpdateRequired).toHaveBeenCalledWith({ updateUrl: "https://example.com/app" });
  });

  it("is not retried by apiFetch: a read answered 426 is sent once", async () => {
    const fetchImpl = vi.fn(async () => json(426, updateRequiredBody()));
    const store = createUpdateRequiredStore();
    const apiFetch = createApiFetch({
      fetchImpl: withAppVersion(fetchImpl, { headers: null, onUpdateRequired: store.set }),
      retryDelayMs: 0,
    });
    expect((await apiFetch("https://api.example/queue/my")).status).toBe(426);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(store.get()).toEqual({ updateUrl: "https://example.com/app" });
  });
});

describe("tryAgain", () => {
  const updates = (over: Partial<OverTheAirUpdates> = {}): OverTheAirUpdates => ({
    isEnabled: true,
    checkForUpdateAsync: vi.fn(async () => ({ isAvailable: false })),
    fetchUpdateAsync: vi.fn(async () => ({ isNew: false })),
    reloadAsync: vi.fn(async () => undefined),
    ...over,
  });

  it("downloads a waiting over-the-air update and restarts on it", async () => {
    const u = updates({ checkForUpdateAsync: vi.fn(async () => ({ isAvailable: true })), fetchUpdateAsync: vi.fn(async () => ({ isNew: true })) });
    const store = { clear: vi.fn() };
    expect(await tryAgain(u, store)).toBe("restarting");
    expect(u.reloadAsync).toHaveBeenCalledTimes(1);
    expect(store.clear).not.toHaveBeenCalled();
  });

  it("clears the screen when there's no update, updates are off, or the check fails", async () => {
    for (const u of [
      updates(),
      updates({ isEnabled: false }),
      updates({ checkForUpdateAsync: vi.fn(async () => Promise.reject(new Error("offline"))) }),
    ]) {
      const store = { clear: vi.fn() };
      expect(await tryAgain(u, store)).toBe("cleared");
      expect(store.clear).toHaveBeenCalledTimes(1);
      expect(u.reloadAsync).not.toHaveBeenCalled();
    }
  });
});
