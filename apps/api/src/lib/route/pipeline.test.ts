import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { Role } from "@qm/shared";
import { signAccessToken } from "@/lib/auth/jwt";
import { checkRateLimit, resetRateLimiterForTests } from "@/lib/rate-limit";
import { notFound } from "@/lib/http";
import { defineRoute, type RateLimitRule } from "./pipeline";

const IP = "198.51.100.4";
const ctx = (params: Record<string, string> = {}) => ({ params: Promise.resolve(params) });

async function bearer(role: Role, organizationId: string | null = null, sub = "u_1"): Promise<string> {
  const { token } = await signAccessToken({ sub, email: "p@example.com", role, organizationId });
  return `Bearer ${token}`;
}

function request(init: { authorization?: string; body?: string; method?: string } = {}): Request {
  const headers: Record<string, string> = { "cf-connecting-ip": IP, "content-type": "application/json" };
  if (init.authorization) headers.authorization = init.authorization;
  return new Request("http://localhost/api/v1/test", {
    method: init.method ?? "POST",
    headers,
    ...(init.body === undefined ? {} : { body: init.body }),
  });
}

const ok = () => Response.json({ ok: true }, { status: 200 });
/** A handler that records what it was given. */
const spy = () => vi.fn((_input: unknown) => ok());
const inputOf = (handler: ReturnType<typeof spy>) => handler.mock.calls[0]?.[0] as Record<string, unknown>;
const fill = (key: string, limit: number) => {
  for (let i = 0; i < limit; i++) checkRateLimit(key, limit, 60_000);
};
async function errorOf(res: Response) {
  return ((await res.json()) as { error: { code: string; message: string } }).error;
}

const limit = (by: RateLimitRule["by"], n = 2): RateLimitRule => ({
  by,
  prefix: "t",
  limit: n,
  windowMs: 60_000,
  message: "Slow down",
});

describe("route pipeline (QM-190)", () => {
  beforeEach(() => resetRateLimiterForTests());
  afterEach(() => vi.restoreAllMocks());

  describe("sign-in and roles", () => {
    it("answers 401 without a session and never runs the handler", async () => {
      const handler = spy();
      const route = defineRoute({ roles: ["USER"], handler });
      const res = await route(request(), ctx());
      expect(res.status).toBe(401);
      expect(await errorOf(res)).toMatchObject({ code: "UNAUTHORIZED" });
      expect(handler).not.toHaveBeenCalled();
    });

    it("answers 403 for a role it doesn't allow", async () => {
      const handler = spy();
      const route = defineRoute({ roles: ["OPERATOR", "SERVICE_PROVIDER"], handler });
      const res = await route(request({ authorization: await bearer("USER") }), ctx());
      expect(res.status).toBe(403);
      expect(await errorOf(res)).toEqual({ code: "FORBIDDEN", message: "Insufficient permissions for this operation" });
      expect(handler).not.toHaveBeenCalled();
    });

    it("hands the verified user to an allowed role", async () => {
      const handler = spy();
      const route = defineRoute({ roles: ["OPERATOR"], handler });
      expect((await route(request({ authorization: await bearer("OPERATOR") }), ctx())).status).toBe(200);
      expect(inputOf(handler).user).toMatchObject({ sub: "u_1", role: "OPERATOR" });
    });

    it("`any` takes every role but still needs a session", async () => {
      const route = defineRoute({ roles: "any", handler: ok });
      for (const role of ["USER", "OPERATOR", "SERVICE_PROVIDER"] as const) {
        expect((await route(request({ authorization: await bearer(role) }), ctx())).status).toBe(200);
      }
      expect((await route(request(), ctx())).status).toBe(401);
    });

    it("`public` needs no session and gives the handler no user, even with a token", async () => {
      const handler = spy();
      const route = defineRoute({ roles: "public", handler });
      expect((await route(request({ authorization: "Bearer junk" }), ctx())).status).toBe(200);
      expect(inputOf(handler).user).toBeNull();
    });
  });

  describe("rate limits", () => {
    it("checks an IP limit before sign-in, keyed `prefix:ip`", async () => {
      const route = defineRoute({ roles: ["USER"], rateLimit: limit("ip"), handler: ok });
      fill(`t:${IP}`, 2);
      const res = await route(request(), ctx());
      expect(res.status).toBe(429);
      expect(await errorOf(res)).toEqual({ code: "RATE_LIMITED", message: "Slow down" });
    });

    it("checks a user limit after sign-in, keyed `prefix:user:ip`", async () => {
      const route = defineRoute({ roles: ["USER"], rateLimit: limit("user+ip"), handler: ok });
      fill(`t:u_1:${IP}`, 2);
      // No session: sign-in answers first.
      expect((await route(request(), ctx())).status).toBe(401);
      expect((await route(request({ authorization: await bearer("USER") }), ctx())).status).toBe(429);
      // Another user has a budget of their own.
      expect((await route(request({ authorization: await bearer("USER", null, "u_2") }), ctx())).status).toBe(200);
    });

    it("keys a `user` limit on the user alone, whatever the IP", async () => {
      const route = defineRoute({ roles: "any", rateLimit: limit("user"), handler: ok });
      fill("t:u_1", 2);
      expect((await route(request({ authorization: await bearer("USER") }), ctx())).status).toBe(429);
    });

    it("allows the budget, then refuses", async () => {
      const handler = spy();
      const route = defineRoute({ roles: "public", rateLimit: { ...limit("ip", 3), by: "ip" }, handler });
      const statuses = [];
      for (let i = 0; i < 4; i++) statuses.push((await route(request(), ctx())).status);
      expect(statuses).toEqual([200, 200, 200, 429]);
      expect(handler).toHaveBeenCalledTimes(3);
    });

    it("checks the role before a user limit, so a refused role spends nothing", async () => {
      const route = defineRoute({ roles: ["OPERATOR"], rateLimit: limit("user+ip", 1), handler: ok });
      expect((await route(request({ authorization: await bearer("USER") }), ctx())).status).toBe(403);
      expect((await route(request({ authorization: await bearer("OPERATOR") }), ctx())).status).toBe(200);
    });

    it("refuses a public route keyed by user, or one requiring an organization, when it loads", () => {
      expect(() =>
        defineRoute({ roles: "public", rateLimit: limit("user") as unknown as RateLimitRule & { by: "ip" }, handler: ok }),
      ).toThrow("A public route can only rate-limit by IP");
      expect(() => defineRoute({ roles: "public", organization: { forbidden: "x" }, handler: ok })).toThrow(
        "A public route has no organization to require",
      );
    });
  });

  describe("organization", () => {
    it("answers 403 with the route's message for an account without one, before the body", async () => {
      const route = defineRoute({
        roles: ["SERVICE_PROVIDER"],
        organization: { forbidden: "Needs an organization" },
        body: z.object({ name: z.string() }),
        handler: ok,
      });
      const res = await route(request({ authorization: await bearer("SERVICE_PROVIDER"), body: "not json" }), ctx());
      expect(res.status).toBe(403);
      expect(await errorOf(res)).toEqual({ code: "FORBIDDEN", message: "Needs an organization" });
    });

    it("hands the organization to the handler", async () => {
      const handler = spy();
      const route = defineRoute({ roles: ["SERVICE_PROVIDER"], organization: { forbidden: "x" }, handler });
      await route(request({ authorization: await bearer("SERVICE_PROVIDER", "org_1") }), ctx());
      expect(inputOf(handler).organizationId).toBe("org_1");
    });
  });

  describe("body", () => {
    const schema = z.object({ name: z.string().min(1) });

    it("answers 400 INVALID_JSON and VALIDATION_ERROR, after sign-in", async () => {
      const route = defineRoute({ roles: ["USER"], body: schema, handler: ok });
      expect((await route(request({ body: "not json" }), ctx())).status).toBe(401);

      const authorization = await bearer("USER");
      const invalidJson = await route(request({ authorization, body: "not json" }), ctx());
      expect(invalidJson.status).toBe(400);
      expect(await errorOf(invalidJson)).toMatchObject({ code: "INVALID_JSON" });

      const invalid = await route(request({ authorization, body: JSON.stringify({ name: "" }) }), ctx());
      expect(invalid.status).toBe(400);
      expect(await errorOf(invalid)).toMatchObject({ code: "VALIDATION_ERROR" });
    });

    it("hands the parsed body to the handler", async () => {
      const handler = spy();
      const route = defineRoute({ roles: "public", body: schema, handler });
      await route(request({ body: JSON.stringify({ name: "Asha", extra: 1 }) }), ctx());
      expect(inputOf(handler).body).toEqual({ name: "Asha" });
    });
  });

  describe("access and the 404 mask", () => {
    it.each(["ENTRY_NOT_FOUND", "LOCATION_NOT_FOUND"] as const)(
      "answers a refused resource with the %s mask and never runs the handler",
      async (code) => {
        const handler = spy();
        const route = defineRoute({
          roles: ["USER"],
          params: ["id"],
          access: { notFound: code, load: async () => null },
          handler,
        });
        const res = await route(request({ authorization: await bearer("USER") }), ctx({ id: "x" }));
        // Exactly the answer an unknown id gets.
        expect(res.status).toBe(404);
        expect(await res.json()).toEqual(await notFound(code).json());
        expect(handler).not.toHaveBeenCalled();
      },
    );

    it("won't type a handler's body or params that the route doesn't declare", () => {
      defineRoute({
        roles: "public",
        // @ts-expect-error: no `body` schema, so the handler can't claim a parsed body.
        handler: (_input: { body: { name: string } }) => ok(),
      });
      defineRoute({
        roles: "public",
        // @ts-expect-error: no `params: ["id"]`, so the handler can't claim one.
        handler: (_input: { params: { id: string } }) => ok(),
      });
    });

    it("fails closed when a load returns undefined", async () => {
      const handler = spy();
      const route = defineRoute({
        roles: "public",
        access: { notFound: "ENTRY_NOT_FOUND", load: async () => undefined as unknown as { id: string } },
        handler,
      });
      const res = await route(request(), ctx());
      expect(res.status).toBe(404);
      expect(handler).not.toHaveBeenCalled();
    });

    it("passes an answer about the request itself through unchanged", async () => {
      const route = defineRoute({
        roles: "public",
        access: { notFound: "LOCATION_NOT_FOUND", load: async () => Response.json({ why: "bad query" }, { status: 400 }) },
        handler: ok,
      });
      const res = await route(request(), ctx());
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ why: "bad query" });
    });

    it("loads with the user, params and body, after the body is valid, and hands the resource on", async () => {
      const load = vi.fn(async (input: { params: { id: string }; body: { n: number } }) => ({
        id: input.params.id,
        n: input.body.n,
      }));
      const handler = spy();
      const route = defineRoute({
        roles: ["USER"],
        params: ["id"],
        body: z.object({ n: z.number() }),
        access: { notFound: "ENTRY_NOT_FOUND", load },
        handler,
      });
      const authorization = await bearer("USER");

      expect((await route(request({ authorization, body: "{}" }), ctx({ id: "e_1" }))).status).toBe(400);
      expect(load).not.toHaveBeenCalled();

      expect((await route(request({ authorization, body: JSON.stringify({ n: 7 }) }), ctx({ id: "e_1" }))).status).toBe(200);
      expect(load.mock.calls[0]?.[0]).toMatchObject({ user: { sub: "u_1" }, params: { id: "e_1" }, body: { n: 7 }, ip: IP });
      expect(inputOf(handler).resource).toEqual({ id: "e_1", n: 7 });
    });

    it("works without a route context (a route with no params)", async () => {
      const handler = spy();
      const route = defineRoute({ roles: "public", handler });
      expect((await route(request())).status).toBe(200);
      expect(inputOf(handler).params).toEqual({});
    });
  });
});
