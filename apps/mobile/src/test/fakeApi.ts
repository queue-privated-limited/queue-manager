/**
 * The API for screen tests (QM-184): stands in for `authFetch` and `apiFetch`, so a screen runs
 * against canned responses and no request leaves the test. Routes are matched by method and path
 * (base URL and query string ignored); each call takes the route's next response, and the last one
 * repeats. A call with no route fails the test.
 */
export type FakeCall = { method: string; path: string; query: string; body: unknown };
type Reply = Response | (() => Response | Promise<Response>);

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

export function apiError(status: number, code: string, message: string, details?: unknown): Response {
  return json({ error: { code, message, ...(details === undefined ? {} : { details }) } }, status);
}

/** A response the test releases when it wants, to hold a screen in its loading state. */
export function deferred(): { reply: () => Promise<Response>; resolve: (res: Response) => void } {
  let resolve: (res: Response) => void = () => undefined;
  const pending = new Promise<Response>((r) => {
    resolve = r;
  });
  return { reply: () => pending, resolve };
}

/** A response that never arrives. */
export const never = (): Promise<Response> => new Promise<Response>(() => undefined);

/** A dropped connection, as fetch reports it. */
export const offline = (): Promise<Response> => Promise.reject(new TypeError("Network request failed"));

export function createFakeApi(baseUrl = "") {
  const routes = new Map<string, Reply[]>();
  const calls: FakeCall[] = [];
  const unrouted: string[] = [];

  async function fetch(input: string, init?: { method?: string; body?: unknown }): Promise<Response> {
    const url = input.startsWith(baseUrl) ? input.slice(baseUrl.length) : input;
    const [path = "", query = ""] = url.split("?");
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : init?.body;
    calls.push({ method, path, query, body });
    const replies = routes.get(`${method} ${path}`) ?? [];
    const reply = replies.length > 1 ? replies.shift() : replies[0];
    if (!reply) {
      unrouted.push(`${method} ${path}`);
      throw new Error(`No fake API route for ${method} ${path}`);
    }
    // A Response body can be read once, so a repeated reply is cloned.
    return typeof reply === "function" ? reply() : reply.clone();
  }

  return {
    fetch,
    calls,
    /** Requests the screen made that no route answered; a test expects none. */
    unrouted,
    on(method: string, path: string, ...replies: Reply[]) {
      routes.set(`${method} ${path}`, replies);
    },
    callsTo(method: string, path: string): FakeCall[] {
      return calls.filter((c) => c.method === method && c.path === path);
    },
    /** The nth call to a route (the first by default); -1 is the latest. Fails if there is none. */
    call(method: string, path: string, n = 0): FakeCall {
      const call = calls.filter((c) => c.method === method && c.path === path).at(n);
      if (!call) throw new Error(`No call ${n} to ${method} ${path}`);
      return call;
    },
  };
}

export type FakeApi = ReturnType<typeof createFakeApi>;
