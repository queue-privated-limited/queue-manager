import { randomUUID } from "node:crypto";

/**
 * QM-142: the few API calls the suite makes directly: setting up and cleaning up its own data, and
 * the RBAC checks. Errors carry the method, path, status and error code only: never a token, a
 * password or a response body, since they can end up in the public HTML report.
 */
/** Errors raised before a connection opened (undici and Node codes). */
const NOT_CONNECTED = new Set(["UND_ERR_CONNECT_TIMEOUT", "ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH"]);

export type ApiResult<T = unknown> = { status: number; body: T; code: string | null };

export class Api {
  constructor(
    private readonly baseUrl: string,
    private readonly token: string | null = null,
  ) {}

  async call<T = Record<string, unknown>>(method: string, path: string, body?: unknown): Promise<ApiResult<T>> {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    const send = () =>
      fetch(`${this.baseUrl}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        // The free dev API may be waking up: allow a slow first answer.
        signal: AbortSignal.timeout(90_000),
      });
    let res: Response;
    for (let attempt = 1; ; attempt += 1) {
      try {
        res = await send();
        break;
      } catch (err) {
        // Retried only when the connection never opened, so no request reached the API twice.
        const code = (err as { cause?: { code?: string } }).cause?.code ?? "";
        if (attempt >= 3 || !NOT_CONNECTED.has(code)) throw new Error(`${method} ${path.split("?")[0]} failed: ${code || "network error"}`);
        await new Promise((resolve) => setTimeout(resolve, 5_000));
      }
    }
    const parsed = (await res.json().catch(() => ({}))) as T & { error?: { code?: string } };
    return { status: res.status, body: parsed, code: parsed?.error?.code ?? null };
  }

  /** Like `call`, but throws (without the body) unless the status is one of `expected`. */
  async ok<T = Record<string, unknown>>(method: string, path: string, body?: unknown, expected: number[] = [200, 201]): Promise<T> {
    const result = await this.call<T>(method, path, body);
    if (!expected.includes(result.status)) {
      throw new Error(`${method} ${path.split("?")[0]} answered ${result.status} ${result.code ?? ""}`.trim());
    }
    return result.body;
  }

  /** Signs in and returns a client holding the access token. */
  static async signIn(baseUrl: string, email: string, password: string): Promise<{ api: Api; refreshToken: string; user: SessionUser }> {
    const body = await new Api(baseUrl).ok<{ user: SessionUser; tokens: { accessToken: string; refreshToken: string } }>(
      "POST",
      "/auth/login",
      { email, password },
      [200],
    );
    return { api: new Api(baseUrl, body.tokens.accessToken), refreshToken: body.tokens.refreshToken, user: body.user };
  }

  /** Ends the session, so its refresh token is revoked. */
  async signOut(refreshToken: string): Promise<void> {
    await this.call("POST", "/auth/logout", { refreshToken }).catch(() => undefined);
  }
}

export type SessionUser = { id: string; name: string; email: string; role: string; organizationId?: string | null };

export type Location = { id: string; name: string; isQueueOpen?: boolean; createdAt?: string };

export const idempotencyKey = () => `e2e-${randomUUID()}`;

/** The signed-in owner's locations (`GET /locations?mine=true`). */
export async function ownLocations(api: Api): Promise<Location[]> {
  const body = await api.ok<{ locations: Location[] }>("GET", "/locations?mine=true&limit=50");
  return body.locations;
}
