import { describe, expect, it, vi } from "vitest";
import type { AuthResponse } from "@qm/shared";
import { createSession, type TokenStorage } from "./session";

const BASE = "https://api.example.com/api/v1";

const authResponse = (n: number): AuthResponse => ({
  user: { id: "u_1", name: "Rohit", email: "rohit@example.com", role: "USER", organizationId: null },
  tokens: { accessToken: `access-${n}`, refreshToken: `refresh-${n}-xxxxxxxxxxxx`, expiresIn: 900 },
});

function memoryStorage(initial: Record<string, string> = {}): TokenStorage & { data: Record<string, string> } {
  const data = { ...initial };
  return {
    data,
    get: async (k) => data[k] ?? null,
    set: async (k, v) => {
      data[k] = v;
    },
    remove: async (k) => {
      delete data[k];
    },
  };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** A fake API: protected calls accept only the current access token; refresh rotates it. */
function fakeApi(
  opts: { refreshStatus?: number; refreshThrows?: boolean; refreshBody?: string; holdRefresh?: Promise<void> } = {},
) {
  let current = 1;
  let valid = "access-1";
  const calls: string[] = [];
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    const path = url.replace(BASE, "");
    calls.push(path);
    if (path === "/auth/refresh") {
      if (opts.refreshThrows) throw new TypeError("Network request failed");
      if (opts.holdRefresh) await opts.holdRefresh;
      if (opts.refreshStatus) return json(opts.refreshStatus, { error: { code: "INVALID_REFRESH_TOKEN" } });
      if (opts.refreshBody !== undefined) return new Response(opts.refreshBody, { status: 200 });
      const sent = JSON.parse(String(init?.body)).refreshToken as string;
      if (sent !== `refresh-${current}-xxxxxxxxxxxx`) return json(401, { error: { code: "REFRESH_TOKEN_REUSED" } });
      current += 1;
      valid = `access-${current}`;
      return json(200, authResponse(current));
    }
    const auth = new Headers(init?.headers).get("Authorization");
    return auth === `Bearer ${valid}` ? json(200, { ok: true }) : json(401, { error: { code: "UNAUTHORIZED" } });
  });
  return {
    fetchImpl,
    calls,
    expireAccessToken: () => {
      valid = "rotated-away";
    },
  };
}

// QM-60: sessions survive the 15-minute access token and app restarts.
describe("session", () => {
  it("adds the access token and passes ordinary responses through", async () => {
    const api = fakeApi();
    const s = createSession({ baseUrl: BASE, storage: memoryStorage(), fetchImpl: api.fetchImpl });
    await s.signIn(authResponse(1));
    const res = await s.authFetch("/queue/my");
    expect(res.status).toBe(200);
    expect(api.calls).toEqual(["/queue/my"]);
  });

  it("refreshes once on 401 and retries the request with the new token", async () => {
    const api = fakeApi();
    const storage = memoryStorage();
    const s = createSession({ baseUrl: BASE, storage, fetchImpl: api.fetchImpl });
    await s.signIn(authResponse(1));
    api.expireAccessToken();
    const res = await s.authFetch("/queue/my");
    expect(res.status).toBe(200);
    expect(api.calls).toEqual(["/queue/my", "/auth/refresh", "/queue/my"]);
    // The rotated refresh token is what's persisted now.
    expect(storage.data["qm.refreshToken"]).toBe("refresh-2-xxxxxxxxxxxx");
  });

  it("makes exactly one refresh for concurrent 401s (reuse would revoke every session)", async () => {
    const api = fakeApi();
    const s = createSession({ baseUrl: BASE, storage: memoryStorage(), fetchImpl: api.fetchImpl });
    await s.signIn(authResponse(1));
    api.expireAccessToken();
    const results = await Promise.all([s.authFetch("/a"), s.authFetch("/b"), s.authFetch("/c")]);
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(api.calls.filter((c) => c === "/auth/refresh")).toHaveLength(1);
  });

  it("signs out with reason 'expired' and clears storage when the refresh token is rejected", async () => {
    const api = fakeApi({ refreshStatus: 401 });
    const storage = memoryStorage();
    const onChange = vi.fn();
    const s = createSession({ baseUrl: BASE, storage, fetchImpl: api.fetchImpl, onChange });
    await s.signIn(authResponse(1));
    api.expireAccessToken();
    const res = await s.authFetch("/queue/my");
    expect(res.status).toBe(401);
    expect(s.current()).toBeNull();
    expect(storage.data).toEqual({});
    expect(onChange).toHaveBeenLastCalledWith(null, "expired");
  });

  it("keeps the session when refresh fails on the network (cold start, bad signal)", async () => {
    const api = fakeApi({ refreshThrows: true });
    const s = createSession({ baseUrl: BASE, storage: memoryStorage(), fetchImpl: api.fetchImpl });
    await s.signIn(authResponse(1));
    api.expireAccessToken();
    const res = await s.authFetch("/queue/my");
    expect(res.status).toBe(401);
    expect(s.current()?.user.id).toBe("u_1");
  });

  // QM-70: API calls now time out, but an abandoned refresh would leave a spent token behind.
  it("sends the refresh with no timeout, and other calls with the default one", async () => {
    const api = fakeApi();
    const s = createSession({ baseUrl: BASE, storage: memoryStorage(), fetchImpl: api.fetchImpl });
    await s.signIn(authResponse(1));
    api.expireAccessToken();
    await s.authFetch("/queue/my");

    const sent = (path: string) => api.fetchImpl.mock.calls.filter(([url]) => url === `${BASE}${path}`).map(([, init]) => init);
    expect(sent("/auth/refresh")).toEqual([expect.objectContaining({ timeoutMs: null })]);
    for (const init of sent("/queue/my")) expect(init).not.toHaveProperty("timeoutMs");
  });

  it("restores a stored session on launch by refreshing", async () => {
    const api = fakeApi();
    const storage = memoryStorage({
      "qm.refreshToken": "refresh-1-xxxxxxxxxxxx",
      "qm.user": JSON.stringify(authResponse(1).user),
    });
    const s = createSession({ baseUrl: BASE, storage, fetchImpl: api.fetchImpl });
    expect(await s.restore()).toBe(true);
    expect(s.current()?.accessToken).toBe("access-2");
    expect((await s.authFetch("/queue/my")).status).toBe(200);
  });

  it("restores nothing without a stored token; offline restore keeps the stored user signed in", async () => {
    const empty = createSession({ baseUrl: BASE, storage: memoryStorage(), fetchImpl: fakeApi().fetchImpl });
    expect(await empty.restore()).toBe(false);

    const storage = memoryStorage({ "qm.refreshToken": "refresh-1-xxxxxxxxxxxx", "qm.user": JSON.stringify(authResponse(1).user) });
    const offline = createSession({ baseUrl: BASE, storage, fetchImpl: fakeApi({ refreshThrows: true }).fetchImpl });
    // Offline at launch keeps the stored user signed in, and never wipes the stored session.
    expect(await offline.restore()).toBe(true);
    expect(storage.data["qm.refreshToken"]).toBe("refresh-1-xxxxxxxxxxxx");
  });

  it("signOut clears memory and storage", async () => {
    const storage = memoryStorage();
    const s = createSession({ baseUrl: BASE, storage, fetchImpl: fakeApi().fetchImpl });
    await s.signIn(authResponse(1));
    await s.signOut();
    expect(s.current()).toBeNull();
    expect(storage.data).toEqual({});
  });

  // QM-60 review: a refresh that finishes after sign-out or sign-in must not win.
  it("stays signed out when a refresh in flight finishes after signOut", async () => {
    let release!: () => void;
    const api = fakeApi({ holdRefresh: new Promise<void>((r) => (release = () => r())) });
    const storage = memoryStorage();
    const onChange = vi.fn();
    const s = createSession({ baseUrl: BASE, storage, fetchImpl: api.fetchImpl, onChange });
    await s.signIn(authResponse(1));
    api.expireAccessToken();
    const pending = s.authFetch("/queue/my");
    await new Promise<void>((r) => setTimeout(() => r(), 0));
    const signingOut = s.signOut(); // the UI updates at once; sign-out then waits for the refresh
    expect(s.current()).toBeNull();
    release();
    await signingOut;
    await pending;
    expect(s.current()).toBeNull();
    expect(storage.data).toEqual({});
    expect(onChange).toHaveBeenLastCalledWith(null, "user");
  });

  it("keeps a fresh signIn when a slow launch restore finishes later", async () => {
    let release!: () => void;
    const api = fakeApi({ holdRefresh: new Promise<void>((r) => (release = () => r())) });
    const storage = memoryStorage({ "qm.refreshToken": "refresh-1-xxxxxxxxxxxx", "qm.user": JSON.stringify(authResponse(1).user) });
    const s = createSession({ baseUrl: BASE, storage, fetchImpl: api.fetchImpl });
    const restoring = s.restore();
    await new Promise<void>((r) => setTimeout(() => r(), 0));
    const other = authResponse(9);
    other.user = { ...other.user, id: "u_other", email: "other@example.com" };
    await s.signIn(other);
    release();
    await restoring;
    expect(s.current()?.user.id).toBe("u_other");
    expect(storage.data["qm.refreshToken"]).toBe("refresh-9-xxxxxxxxxxxx");
  });

  it("signs out cleanly when a 200 refresh can't be read (the old token is already spent)", async () => {
    const api = fakeApi({ refreshBody: "not json" });
    const storage = memoryStorage();
    const s = createSession({ baseUrl: BASE, storage, fetchImpl: api.fetchImpl });
    await s.signIn(authResponse(1));
    api.expireAccessToken();
    await s.authFetch("/queue/my");
    expect(s.current()).toBeNull();
    expect(storage.data).toEqual({});
  });

  it("treats 5xx and 429 from refresh as transient and keeps the session", async () => {
    for (const status of [502, 429]) {
      const api = fakeApi({ refreshStatus: status });
      const s = createSession({ baseUrl: BASE, storage: memoryStorage(), fetchImpl: api.fetchImpl });
      await s.signIn(authResponse(1));
      api.expireAccessToken();
      expect((await s.authFetch("/queue/my")).status).toBe(401);
      expect(s.current()?.user.id).toBe("u_1");
    }
  });

  // QM-116: an app too old for the API must keep its sign-in through the update.
  it("keeps the session, in memory and stored, when refresh answers 426 update required", async () => {
    const api = fakeApi({ refreshStatus: 426 });
    const storage = memoryStorage();
    const s = createSession({ baseUrl: BASE, storage, fetchImpl: api.fetchImpl });
    await s.signIn(authResponse(1));
    api.expireAccessToken();
    await s.authFetch("/queue/my");
    expect(s.current()?.user.id).toBe("u_1");
    expect(storage.data["qm.refreshToken"]).toBe("refresh-1-xxxxxxxxxxxx");

    const launch = memoryStorage({ "qm.refreshToken": "refresh-1-xxxxxxxxxxxx", "qm.user": JSON.stringify(authResponse(1).user) });
    const restored = createSession({ baseUrl: BASE, storage: launch, fetchImpl: fakeApi({ refreshStatus: 426 }).fetchImpl });
    expect(await restored.restore()).toBe(true);
    expect(launch.data["qm.refreshToken"]).toBe("refresh-1-xxxxxxxxxxxx");
  });

  it("does not refresh again or loop when the retried request is still 401", async () => {
    const api = fakeApi();
    const s = createSession({ baseUrl: BASE, storage: memoryStorage(), fetchImpl: api.fetchImpl });
    await s.signIn(authResponse(1));
    api.fetchImpl.mockImplementation(async (url: string) =>
      url.endsWith("/auth/refresh") ? json(200, authResponse(2)) : json(401, { error: { code: "UNAUTHORIZED" } }),
    );
    const res = await s.authFetch("/auth/me");
    expect(res.status).toBe(401);
    expect(api.fetchImpl.mock.calls.map((c) => String(c[0]).replace(BASE, ""))).toEqual(["/auth/me", "/auth/refresh", "/auth/me"]);
  });

  it("on a cold or unreachable API at launch, shows the stored user and refreshes on first use", async () => {
    const storage = memoryStorage({ "qm.refreshToken": "refresh-1-xxxxxxxxxxxx", "qm.user": JSON.stringify(authResponse(1).user) });
    const api = fakeApi({ refreshThrows: true });
    const s = createSession({ baseUrl: BASE, storage, fetchImpl: api.fetchImpl });
    expect(await s.restore()).toBe(true);
    expect(s.current()?.user.id).toBe("u_1");
    expect(storage.data["qm.refreshToken"]).toBe("refresh-1-xxxxxxxxxxxx");
  });

  it("drops an unreadable stored user instead of failing every launch", async () => {
    const storage = memoryStorage({ "qm.refreshToken": "refresh-1-xxxxxxxxxxxx", "qm.user": "{not json" });
    const s = createSession({ baseUrl: BASE, storage, fetchImpl: fakeApi().fetchImpl });
    expect(await s.restore()).toBe(false);
    expect(storage.data).toEqual({});
  });

  it("keeps working in memory and forgets the stored token when persisting fails", async () => {
    const storage = memoryStorage();
    storage.set = async () => {
      throw new Error("keystore unavailable");
    };
    const s = createSession({ baseUrl: BASE, storage, fetchImpl: fakeApi().fetchImpl });
    await s.signIn(authResponse(1));
    expect(s.current()?.user.id).toBe("u_1");
    expect(storage.data).toEqual({});
  });

  // QM-60 re-review: never abort a refresh the server may still process (that spends the token).
  it("stops waiting after the wait limit but lets the slow refresh land, without a second refresh", async () => {
    let release!: () => void;
    const api = fakeApi({ holdRefresh: new Promise<void>((r) => (release = () => r())) });
    const storage = memoryStorage();
    const s = createSession({ baseUrl: BASE, storage, fetchImpl: api.fetchImpl, refreshWaitMs: 20 });
    await s.signIn(authResponse(1));
    api.expireAccessToken();
    // Callers give up waiting, the session is kept, and the original refresh is still running.
    expect((await s.authFetch("/queue/my")).status).toBe(401);
    expect(s.current()?.refreshToken).toBe("refresh-1-xxxxxxxxxxxx");
    expect((await s.authFetch("/queue/my")).status).toBe(401);
    expect(api.calls.filter((c) => c === "/auth/refresh")).toHaveLength(1);
    // When the server finally answers, the rotated tokens are applied and used.
    release();
    await new Promise<void>((r) => setTimeout(() => r(), 0));
    await new Promise<void>((r) => setTimeout(() => r(), 0));
    expect(s.current()?.refreshToken).toBe("refresh-2-xxxxxxxxxxxx");
    expect(storage.data["qm.refreshToken"]).toBe("refresh-2-xxxxxxxxxxxx");
    expect((await s.authFetch("/queue/my")).status).toBe(200);
  });

  it("a save that finishes after sign-out leaves nothing stored", async () => {
    let releaseWrite!: () => void;
    const gate = new Promise<void>((r) => (releaseWrite = () => r()));
    const storage = memoryStorage();
    const realSet = storage.set;
    let first = true;
    storage.set = async (k, v) => {
      if (first) {
        first = false;
        await gate; // the first write is slow
      }
      await realSet(k, v);
    };
    const s = createSession({ baseUrl: BASE, storage, fetchImpl: fakeApi().fetchImpl });
    const signingIn = s.signIn(authResponse(1));
    await new Promise<void>((r) => setTimeout(() => r(), 0));
    await s.signOut();
    releaseWrite();
    await signingIn;
    expect(s.current()).toBeNull();
    expect(storage.data).toEqual({});
  });

  // QM-82: sign-out also revokes the refresh token on the server, best effort.
  it("signOut asks the server to revoke the refresh token after clearing the device", async () => {
    const api = fakeApi();
    const storage = memoryStorage();
    const s = createSession({ baseUrl: BASE, storage, fetchImpl: api.fetchImpl });
    await s.signIn(authResponse(1));
    await s.signOut();
    expect(storage.data).toEqual({});
    const logoutCall = api.fetchImpl.mock.calls.find((c) => String(c[0]).endsWith("/auth/logout"));
    expect(logoutCall).toBeDefined();
    expect(JSON.parse(String(logoutCall![1]?.body))).toEqual({ refreshToken: "refresh-1-xxxxxxxxxxxx" });
  });

  it("signOut still signs out on the device when the server can't be reached", async () => {
    const storage = memoryStorage();
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.endsWith("/auth/logout")) throw new TypeError("Network request failed");
      return json(200, {});
    });
    const s = createSession({ baseUrl: BASE, storage, fetchImpl });
    await s.signIn(authResponse(1));
    await expect(s.signOut()).resolves.toBeUndefined();
    expect(s.current()).toBeNull();
    expect(storage.data).toEqual({});
  });

  // QM-82 review: never post a token whose rotation is pending; revoke the rotated one instead.
  it("signing out during a refresh revokes the rotated token, never the one being rotated", async () => {
    let release!: () => void;
    const api = fakeApi({ holdRefresh: new Promise<void>((r) => (release = () => r())) });
    const s = createSession({ baseUrl: BASE, storage: memoryStorage(), fetchImpl: api.fetchImpl });
    await s.signIn(authResponse(1));
    api.expireAccessToken();
    const pending = s.authFetch("/queue/my");
    await new Promise<void>((r) => setTimeout(() => r(), 0));
    const signingOut = s.signOut();
    // While the refresh is pending, nothing has been posted to logout yet.
    expect(api.fetchImpl.mock.calls.some((c) => String(c[0]).endsWith("/auth/logout"))).toBe(false);
    release();
    await signingOut;
    await pending;
    const logoutBodies = api.fetchImpl.mock.calls
      .filter((c) => String(c[0]).endsWith("/auth/logout"))
      .map((c) => JSON.parse(String(c[1]?.body)).refreshToken);
    expect(logoutBodies).toEqual(["refresh-2-xxxxxxxxxxxx"]);
    expect(s.current()).toBeNull();
  });

  it("clears the device before calling the server on sign-out", async () => {
    const storage = memoryStorage();
    let stateAtLogout: unknown = "unset";
    let storedAtLogout: unknown = "unset";
    const s = createSession({
      baseUrl: BASE,
      storage,
      fetchImpl: async (url: string) => {
        if (url.endsWith("/auth/logout")) {
          stateAtLogout = s.current();
          storedAtLogout = { ...storage.data };
        }
        return new Response(null, { status: 204 });
      },
    });
    await s.signIn(authResponse(1));
    await s.signOut();
    expect(stateAtLogout).toBeNull();
    expect(storedAtLogout).toEqual({});
  });
});
