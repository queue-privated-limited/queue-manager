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

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });

const updateRequiredBody = (details: unknown = { minVersion: "0.9.0", updateUrl: "https://example.com/app" }) => ({
  error: { code: "APP_UPDATE_REQUIRED", message: "This version of Queue Manager is no longer supported.", details },
});

/** The API's 426, with the link in its header as the API sends it (QM-118). */
const updateRequired426 = (updateUrl: string | null = "https://example.com/app") =>
  json(
    426,
    updateRequiredBody(updateUrl ? { minVersion: "0.9.0", updateUrl } : { minVersion: "0.9.0" }),
    updateUrl ? { "X-App-Update-Url": updateUrl } : {},
  );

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
  it("reads the API's 426 and the link from its header, leaving the body unread", () => {
    const res = updateRequired426();
    expect(readUpdateRequired(res)).toEqual({ updateUrl: "https://example.com/app" });
    expect(res.bodyUsed).toBe(false);
  });

  it("works without a link, and drops a link that isn't http(s)", () => {
    expect(readUpdateRequired(updateRequired426(null))).toEqual({ updateUrl: null });
    expect(readUpdateRequired(json(426, {}, { "X-App-Update-Url": "javascript:alert(1)" }))).toEqual({ updateUrl: null });
  });

  it("decides from the status alone: any 426, whatever its body; nothing else", () => {
    // Only the API's minimum-version check answers 426 (ADR-005), and the body may be unreadable.
    expect(readUpdateRequired(new Response("not json", { status: 426 }))).toEqual({ updateUrl: null });
    expect(readUpdateRequired(json(200, { ok: true }))).toBeNull();
    expect(readUpdateRequired(json(401, { error: { code: "UNAUTHORIZED", message: "x" } }))).toBeNull();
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
    const wrapped = withAppVersion(async () => updateRequired426(), { headers: null, onUpdateRequired });
    const res = await wrapped("https://api.example/queue/join", { method: "POST" });
    expect(res.status).toBe(426);
    expect((await res.json()).error.code).toBe("APP_UPDATE_REQUIRED");
    expect(onUpdateRequired).toHaveBeenCalledWith({ updateUrl: "https://example.com/app" });
  });

  it("is not retried by apiFetch: a read answered 426 is sent once", async () => {
    const fetchImpl = vi.fn(async () => updateRequired426());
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

// QM-118: at startup on the phone, the first 426s showed the screens' own errors instead of
// "Update required". Every one of them reached the store only through a read of a copy of the body
// (Response.clone()), which on the phone's fetch can fail or never finish; the failure was
// swallowed, so the store stayed empty until some later 426 happened to read fine.
describe("a 426 at startup, before anything subscribes (QM-118)", () => {
  /** A 426 as the phone's fetch can hand it over: status and headers, but a body that can't be read. */
  const unreadable426 = (body: "rejects" | "never") => {
    const read = () => (body === "rejects" ? Promise.reject(new TypeError("body stream errored")) : new Promise<never>(() => undefined));
    const res = {
      status: 426,
      ok: false,
      headers: new Headers({ "Content-Type": "application/json", "X-App-Update-Url": "https://example.com/app" }),
      json: read,
      text: read,
      clone: () => res,
    };
    return res as unknown as Response;
  };

  for (const body of ["rejects", "never"] as const) {
    it(`shows Update required to a screen that subscribes afterwards, when the body read ${body === "rejects" ? "fails" : "never finishes"}`, async () => {
      const store = createUpdateRequiredStore();
      const apiFetch = createApiFetch({
        fetchImpl: withAppVersion(async () => unreadable426(body), { headers: null, onUpdateRequired: store.set }),
        retryDelayMs: 0,
        readTimeoutMs: 1_000,
      });

      // The queue screen's first load, before the root layout has subscribed.
      const res = await Promise.race([
        apiFetch("https://api.example/queue/my"),
        new Promise<"stuck">((resolve) => setTimeout(() => resolve("stuck"), 200)),
      ]);
      expect(res).not.toBe("stuck");
      expect((res as Response).status).toBe(426);

      // The root layout subscribes now and reads the store's current value on mount.
      const listener = vi.fn();
      store.subscribe(listener);
      expect(store.get()).toEqual({ updateUrl: "https://example.com/app" });
    });
  }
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
