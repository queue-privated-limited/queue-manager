import { AuthResponseSchema, AuthUserSchema, type AuthResponse, type AuthUser } from "@qm/shared";
import type { ApiFetch, ApiRequestInit } from "../api/apiFetch";

/** Where the refresh token and user live between launches (QM-60). Async so native secure storage fits. */
export interface TokenStorage {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

export type SessionState = { user: AuthUser; accessToken: string; refreshToken: string };
export type SignOutReason = "user" | "expired";

const KEY_REFRESH = "qm.refreshToken";
const KEY_USER = "qm.user";
/**
 * How long callers wait for a refresh before carrying on as if offline. The refresh request itself
 * is never aborted: the server may still rotate the token (e.g. after a Render cold start), and a
 * client that gave up would keep the spent token and trip reuse detection on its next refresh.
 */
const REFRESH_WAIT_MS = 15_000;

type RefreshOutcome = "ok" | "invalid" | "network";

/**
 * The app's session (QM-60). Access tokens last 15 minutes, so every authenticated call goes
 * through authFetch: on a 401 it refreshes once and retries.
 *
 * - Refreshes are single-flight: the API revokes every session when a refresh token is reused.
 * - A rejected refresh signs the user out; a network failure, 429 or 5xx keeps the session.
 * - Every sign-in and sign-out starts a new generation. A refresh that finishes in an older
 *   generation is ignored, so it can never undo a sign-out or replace a newer sign-in.
 */
export function createSession({
  baseUrl,
  storage,
  fetchImpl,
  onChange,
  refreshWaitMs = REFRESH_WAIT_MS,
}: {
  baseUrl: string;
  storage: TokenStorage;
  /** The app's API fetch: it times requests out, except where a call opts out (QM-70). */
  fetchImpl: ApiFetch;
  onChange?: (state: SessionState | null, reason?: SignOutReason) => void;
  /** Test hook: how long callers wait for a refresh. */
  refreshWaitMs?: number;
}) {
  let state: SessionState | null = null;
  let generation = 0;
  let inFlight: { generation: number; promise: Promise<RefreshOutcome> } | null = null;

  async function persist(next: SessionState, gen: number) {
    try {
      await storage.set(KEY_REFRESH, next.refreshToken);
      if (gen !== generation) return forget(); // signed out (or in again) mid-save
      await storage.set(KEY_USER, JSON.stringify(next.user));
      if (gen !== generation) return forget();
    } catch {
      // Couldn't save (e.g. keystore unavailable): keep the in-memory session, but never leave an
      // older, already-rotated token behind, because presenting it later revokes every session.
      await forget();
    }
  }

  async function forget() {
    try {
      await storage.remove(KEY_REFRESH);
      await storage.remove(KEY_USER);
    } catch {
      // nothing more to do
    }
  }

  /** Update memory and the UI first, then storage, so storage errors can't leave the UI stale. */
  async function apply(session: AuthResponse) {
    state = { user: session.user, accessToken: session.tokens.accessToken, refreshToken: session.tokens.refreshToken };
    onChange?.(state);
    await persist(state, generation);
  }

  async function clear(reason: SignOutReason) {
    generation += 1;
    state = null;
    onChange?.(null, reason);
    await forget();
  }

  /** Ask the server to revoke a refresh token (QM-82). Best effort: failures leave it to expire. */
  async function revoke(refreshToken: string) {
    try {
      await fetchImpl(`${baseUrl}/auth/logout`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken }),
      });
    } catch {
      // the token expires on its own
    }
  }

  async function doRefresh(refreshToken: string, gen: number): Promise<RefreshOutcome> {
    let res: Response;
    try {
      res = await fetchImpl(`${baseUrl}/auth/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken }),
        // Never aborted (see REFRESH_WAIT_MS): callers stop waiting, the request carries on.
        timeoutMs: null,
      });
    } catch {
      return "network";
    }
    // Transient: keep the session. 426 is "update the app" (QM-116); the sign-in must survive it.
    if (res.status === 426 || res.status === 429 || res.status >= 500) return "network";
    // From here the server has decided. If a sign-in or sign-out happened meanwhile, ignore it.
    if (!res.ok) {
      if (gen === generation) await clear("expired");
      return "invalid";
    }
    const parsed = AuthResponseSchema.safeParse(await res.json().catch(() => null));
    if (gen !== generation) {
      // Signed out (or in again) while this refresh was running: the server just issued a token
      // nobody will use, so revoke it rather than leave it valid until it expires (QM-82).
      if (parsed.success) await revoke(parsed.data.tokens.refreshToken);
      return "invalid";
    }
    if (!parsed.success) {
      // A 200 means the old token is already spent, so keeping it would trip reuse detection.
      await clear("expired");
      return "invalid";
    }
    await apply(parsed.data);
    return "ok";
  }

  function refresh(refreshToken: string): Promise<RefreshOutcome> {
    if (!inFlight || inFlight.generation !== generation) {
      const gen = generation;
      const promise = doRefresh(refreshToken, gen).finally(() => {
        if (inFlight?.promise === promise) inFlight = null;
      });
      inFlight = { generation: gen, promise };
    }
    // Bound the wait, not the request: a slow refresh keeps running (and stays the one in flight,
    // so no second refresh starts) and is applied whenever it lands.
    const real = inFlight.promise;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waitLimit = new Promise<RefreshOutcome>((resolve) => {
      timer = setTimeout(() => resolve("network"), refreshWaitMs);
    });
    return Promise.race([real, waitLimit]).finally(() => clearTimeout(timer));
  }

  async function authFetch(path: string, init: ApiRequestInit = {}): Promise<Response> {
    const send = (token: string | undefined) => {
      const headers = new Headers(init.headers);
      if (token) headers.set("Authorization", `Bearer ${token}`);
      return fetchImpl(`${baseUrl}${path}`, { ...init, headers });
    };

    const usedToken = state?.accessToken;
    const res = await send(usedToken);
    if (res.status !== 401 || !state) return res;

    // Another call may already have rotated the token while this one was in flight.
    if (state.accessToken && state.accessToken !== usedToken) return send(state.accessToken);

    const outcome = await refresh(state.refreshToken);
    return outcome === "ok" && state ? send(state.accessToken) : res;
  }

  return {
    current: () => state,
    async signIn(session: AuthResponse) {
      generation += 1;
      await apply(session);
    },
    /** Clears the device first (instant, works offline), then asks the server to revoke the token (QM-82). */
    async signOut() {
      const refreshToken = state?.refreshToken;
      // A refresh may be rotating this very token. Posting it now could look like token reuse to
      // the server and revoke every session on every device, so let the refresh finish first.
      const pending = inFlight?.generation === generation ? inFlight.promise : null;
      await clear("user");
      if (!refreshToken) return;
      if (pending) {
        // If it landed, doRefresh already revoked the token it was given. If it never reached
        // the server ("network"), the old token is still live: revoke that.
        if ((await pending) !== "network") return;
      }
      await revoke(refreshToken);
    },
    authFetch,
    /** On launch: resume a stored session. True when the user is signed in afterwards. */
    async restore(): Promise<boolean> {
      const gen = generation;
      const refreshToken = await storage.get(KEY_REFRESH).catch(() => null);
      if (!refreshToken) return false;
      let stored: unknown = null;
      try {
        stored = JSON.parse((await storage.get(KEY_USER)) ?? "null");
      } catch {
        stored = null;
      }
      const user = AuthUserSchema.safeParse(stored);
      if (!user.success) {
        await forget();
        return false;
      }
      const outcome = await refresh(refreshToken);
      if (outcome === "ok") return true;
      // Server unreachable (cold start, offline): show the stored user now; the first API call
      // returns 401 and refreshes then. Skip if a sign-in or sign-out happened meanwhile.
      if (outcome === "network" && gen === generation && !state) {
        state = { user: user.data, accessToken: "", refreshToken };
        onChange?.(state);
        return true;
      }
      return Boolean(state);
    },
  };
}

export type Session = ReturnType<typeof createSession>;
