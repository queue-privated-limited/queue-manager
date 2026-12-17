/**
 * The API for screen tests (QM-184): stands in for `authFetch` and `apiFetch`, so a screen runs
 * against canned responses and no request leaves the test. Routes are matched by method and path
 * (base URL and query string ignored); each call takes the route's next response, and the last one
 * repeats. A call with no route fails the test.
 *
 * Canned bodies are held to the contract (QM-189): a JSON answer on a route the app reads must
 * match the route's shared response schema, or the shared error envelope when it is a refusal.
 * One that doesn't is listed in `contractErrors` and the call fails, so a fake can't drift from
 * what the API sends.
 */
import { ApiErrorSchema } from "@qm/shared";
import { responseSchemaFor } from "../api/qmApi";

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
  const contractErrors: string[] = [];

  /** Fails the call when a JSON body breaks the contract; other bodies (a proxy's page) pass. */
  async function checked(method: string, path: string, res: Response): Promise<Response> {
    const schema = responseSchemaFor(method, path);
    if (!schema) return res;
    let body: unknown;
    try {
      body = JSON.parse(await res.clone().text());
    } catch {
      return res;
    }
    if ((res.ok ? schema : ApiErrorSchema).safeParse(body).success) return res;
    const problem = `${method} ${path} answered ${res.status} with a body the contract doesn't allow: ${JSON.stringify(body)}`;
    contractErrors.push(problem);
    throw new Error(problem);
  }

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
    return checked(method, path, typeof reply === "function" ? await reply() : reply.clone());
  }

  return {
    fetch,
    calls,
    /** Requests the screen made that no route answered; a test expects none. */
    unrouted,
    /** Canned bodies that broke the contract; a test expects none. */
    contractErrors,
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
