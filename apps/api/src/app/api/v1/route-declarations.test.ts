import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Role } from "@qm/shared";
import { signAccessToken } from "@/lib/auth/jwt";
import * as prismaModule from "@/lib/prisma";
import { checkRateLimit, resetRateLimiterForTests } from "@/lib/rate-limit";
import * as forgotPassword from "./auth/forgot-password/route";
import * as inviteOperator from "./auth/invite-operator/route";
import * as login from "./auth/login/route";
import * as logout from "./auth/logout/route";
import * as me from "./auth/me/route";
import * as phoneVerifyCheck from "./auth/phone/verify/check/route";
import * as phoneVerifyStart from "./auth/phone/verify/start/route";
import * as refresh from "./auth/refresh/route";
import * as register from "./auth/register/route";
import * as resendVerification from "./auth/resend-verification/route";
import * as resetPassword from "./auth/reset-password/route";
import * as verifyEmail from "./auth/verify-email/route";
import * as insights from "./insights/route";
import * as locations from "./locations/route";
import * as location from "./locations/[id]/route";
import * as locationOperators from "./locations/[id]/operators/route";
import * as locationOperator from "./locations/[id]/operators/[userId]/route";
import * as alerts from "./queue/[id]/alerts/route";
import * as cancel from "./queue/[id]/cancel/route";
import * as notifications from "./queue/[id]/notifications/route";
import * as walkInAlertsOff from "./queue/[id]/alerts/off/route";
import * as walkInCodeCheck from "./queue/[id]/phone/verify/check/route";
import * as walkInCodeStart from "./queue/[id]/phone/verify/start/route";
import * as status from "./queue/[id]/status/route";
import * as callNext from "./queue/call-next/route";
import * as closeDay from "./queue/close-day/route";
import * as joinQueue from "./queue/join/route";
import * as live from "./queue/live/route";
import * as queueLocations from "./queue/locations/route";
import * as my from "./queue/my/route";
import * as reopen from "./queue/reopen/route";
import * as stream from "./queue/stream/route";
import * as walkIn from "./queue/walk-in/route";

/**
 * QM-190: what each route declares on the request side, pinned from the outside, so the
 * route pipeline (lib/route) can't change it unnoticed: who may call it, its rate-limit key,
 * budget, window and message, and whether the limit runs before sign-in (keyed by IP) or after it
 * (keyed by the user). The pipeline's own behaviour is tested once in lib/route/pipeline.test.ts.
 */

type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>;
type Method = "GET" | "POST" | "PATCH" | "DELETE";

const IP = "203.0.113.7";
const SUB = "u_decl";
const ALL_ROLES: readonly Role[] = ["USER", "OPERATOR", "SERVICE_PROVIDER"];
const PARAMS = { id: "id_decl", userId: "user_decl" };

interface RouteCase {
  name: string;
  method: Method;
  handler: Handler;
  /** `public`: no sign-in; `any`: any signed-in role. */
  roles: readonly Role[] | "any" | "public";
  limit?: {
    key: string;
    budget: number;
    windowMs: number;
    message: string;
    /** `ip`: checked before sign-in; `user`: after it. */
    before: "auth" | "none";
  };
}

const h = (fn: unknown) => fn as Handler;
const MIN = 60_000;

const cases: RouteCase[] = [
  // Public, limited per IP.
  { name: "POST /auth/forgot-password", method: "POST", handler: h(forgotPassword.POST), roles: "public",
    limit: { key: `auth:forgot:${IP}`, budget: 10, windowMs: MIN, message: "Too many password reset requests", before: "auth" } },
  { name: "POST /auth/login", method: "POST", handler: h(login.POST), roles: "public",
    limit: { key: `auth:login:${IP}`, budget: 20, windowMs: MIN, message: "Too many login attempts", before: "auth" } },
  { name: "POST /auth/logout", method: "POST", handler: h(logout.POST), roles: "public",
    limit: { key: `auth:logout:${IP}`, budget: 30, windowMs: MIN, message: "Too many requests", before: "auth" } },
  { name: "POST /auth/refresh", method: "POST", handler: h(refresh.POST), roles: "public",
    limit: { key: `auth:refresh:${IP}`, budget: 30, windowMs: MIN, message: "Too many refresh attempts", before: "auth" } },
  { name: "POST /auth/register", method: "POST", handler: h(register.POST), roles: "public",
    limit: { key: `auth:register:${IP}`, budget: 10, windowMs: MIN, message: "Too many registration attempts", before: "auth" } },
  { name: "POST /auth/resend-verification", method: "POST", handler: h(resendVerification.POST), roles: "public",
    limit: { key: `auth:resend-verification:${IP}`, budget: 10, windowMs: MIN, message: "Too many requests", before: "auth" } },
  { name: "POST /auth/reset-password", method: "POST", handler: h(resetPassword.POST), roles: "public",
    limit: { key: `auth:reset:${IP}`, budget: 10, windowMs: MIN, message: "Too many reset attempts", before: "auth" } },
  { name: "POST /auth/verify-email", method: "POST", handler: h(verifyEmail.POST), roles: "public",
    limit: { key: `auth:verify-email:${IP}`, budget: 10, windowMs: MIN, message: "Too many attempts", before: "auth" } },
  { name: "GET /locations", method: "GET", handler: h(locations.GET), roles: "public",
    limit: { key: `locations-list:${IP}`, budget: 600, windowMs: MIN, message: "Too many requests. Try again in a minute.", before: "auth" } },
  { name: "GET /locations/:id", method: "GET", handler: h(location.GET), roles: "public" },

  // Signed in, limited per IP before sign-in.
  { name: "POST /queue/join", method: "POST", handler: h(joinQueue.POST), roles: ["USER"],
    limit: { key: `queue:join:${IP}`, budget: 30, windowMs: MIN, message: "Too many queue join attempts", before: "auth" } },
  { name: "POST /auth/invite-operator", method: "POST", handler: h(inviteOperator.POST), roles: ["SERVICE_PROVIDER"],
    limit: { key: `auth:invite:${IP}`, budget: 20, windowMs: MIN, message: "Too many invite attempts", before: "auth" } },
  // QM-214: an early per-IP filter only; the durable caps are in the handler (ADR-008 decision 3).
  { name: "POST /auth/phone/verify/start", method: "POST", handler: h(phoneVerifyStart.POST), roles: ["USER"],
    limit: { key: `auth:phone-verify:start:${IP}`, budget: 10, windowMs: MIN, message: "Too many verification requests. Try again in a minute.", before: "auth" } },
  { name: "POST /auth/phone/verify/check", method: "POST", handler: h(phoneVerifyCheck.POST), roles: ["USER"],
    limit: { key: `auth:phone-verify:check:${IP}`, budget: 20, windowMs: MIN, message: "Too many code checks. Try again in a minute.", before: "auth" } },

  // Signed in, limited per user (and IP) after sign-in.
  { name: "POST /queue/call-next", method: "POST", handler: h(callNext.POST), roles: ["OPERATOR", "SERVICE_PROVIDER"],
    limit: { key: `queue-call-next:${SUB}:${IP}`, budget: 60, windowMs: MIN, message: "Too many call-next requests", before: "none" } },
  { name: "PATCH /queue/:id/status", method: "PATCH", handler: h(status.PATCH), roles: ["OPERATOR", "SERVICE_PROVIDER"],
    limit: { key: `queue-status:${SUB}:${IP}`, budget: 60, windowMs: MIN, message: "Too many status update requests", before: "none" } },
  { name: "POST /queue/close-day", method: "POST", handler: h(closeDay.POST), roles: ["OPERATOR", "SERVICE_PROVIDER"],
    limit: { key: `queue-day:${SUB}:${IP}`, budget: 30, windowMs: MIN, message: "Too many close or reopen requests", before: "none" } },
  { name: "POST /queue/reopen", method: "POST", handler: h(reopen.POST), roles: ["OPERATOR", "SERVICE_PROVIDER"],
    limit: { key: `queue-day:${SUB}:${IP}`, budget: 30, windowMs: MIN, message: "Too many close or reopen requests", before: "none" } },
  { name: "POST /queue/walk-in", method: "POST", handler: h(walkIn.POST), roles: ["OPERATOR", "SERVICE_PROVIDER"],
    limit: { key: `queue-walkin:${SUB}:${IP}`, budget: 60, windowMs: MIN, message: "Too many walk-in intake requests", before: "none" } },
  // QM-215: a per-user filter only; the durable caps are in the handler (ADR-008).
  { name: "POST /queue/:id/phone/verify/start", method: "POST", handler: h(walkInCodeStart.POST), roles: ["OPERATOR", "SERVICE_PROVIDER"],
    limit: { key: `queue-phone-verify-start:${SUB}:${IP}`, budget: 20, windowMs: MIN, message: "Too many code requests. Try again in a minute.", before: "none" } },
  { name: "POST /queue/:id/phone/verify/check", method: "POST", handler: h(walkInCodeCheck.POST), roles: ["OPERATOR", "SERVICE_PROVIDER"],
    limit: { key: `queue-phone-verify-check:${SUB}:${IP}`, budget: 30, windowMs: MIN, message: "Too many code checks. Try again in a minute.", before: "none" } },
  { name: "POST /queue/:id/alerts/off", method: "POST", handler: h(walkInAlertsOff.POST), roles: ["OPERATOR", "SERVICE_PROVIDER"],
    limit: { key: `queue-alerts-off:${SUB}:${IP}`, budget: 30, windowMs: MIN, message: "Too many alert changes. Try again in a minute.", before: "none" } },
  { name: "GET /queue/live", method: "GET", handler: h(live.GET), roles: ["OPERATOR", "SERVICE_PROVIDER"],
    limit: { key: `queue-live:${SUB}:${IP}`, budget: 120, windowMs: MIN, message: "Too many live queue requests", before: "none" } },
  { name: "GET /queue/stream", method: "GET", handler: h(stream.GET), roles: ALL_ROLES,
    limit: { key: `queue-stream:${SUB}:${IP}`, budget: 30, windowMs: MIN, message: "Too many stream connections", before: "none" } },
  { name: "POST /queue/:id/cancel", method: "POST", handler: h(cancel.POST), roles: ["USER"],
    limit: { key: `queue-cancel:${SUB}:${IP}`, budget: 20, windowMs: MIN, message: "Too many cancel requests", before: "none" } },
  { name: "PATCH /queue/:id/alerts", method: "PATCH", handler: h(alerts.PATCH), roles: ["USER"],
    limit: { key: `queue-alerts:${SUB}`, budget: 20, windowMs: MIN, message: "Too many alert changes", before: "none" } },
  { name: "GET /insights", method: "GET", handler: h(insights.GET), roles: ["SERVICE_PROVIDER"],
    limit: { key: `insights:${SUB}:${IP}`, budget: 60, windowMs: MIN, message: "Too many insights requests", before: "none" } },
  { name: "GET /locations/:id/operators", method: "GET", handler: h(locationOperators.GET), roles: ["SERVICE_PROVIDER"],
    limit: { key: `operators:${SUB}:${IP}`, budget: 60, windowMs: MIN, message: "Too many requests. Wait a minute, then try again.", before: "none" } },
  { name: "DELETE /locations/:id/operators/:userId", method: "DELETE", handler: h(locationOperator.DELETE), roles: ["SERVICE_PROVIDER"],
    limit: { key: `operators:${SUB}:${IP}`, budget: 60, windowMs: MIN, message: "Too many requests. Wait a minute, then try again.", before: "none" } },
  { name: "PATCH /auth/me", method: "PATCH", handler: h(me.PATCH), roles: "any",
    limit: { key: `auth:me:patch:${SUB}`, budget: 10, windowMs: MIN, message: "Too many profile updates. Try again in a minute.", before: "none" } },
  { name: "DELETE /auth/me", method: "DELETE", handler: h(me.DELETE), roles: "any",
    limit: { key: `auth:me:delete:${SUB}`, budget: 5, windowMs: 15 * MIN, message: "Too many attempts. Try again in 15 minutes.", before: "none" } },

  // Signed in, no limit of their own.
  { name: "GET /auth/me", method: "GET", handler: h(me.GET), roles: "any" },
  { name: "GET /queue/:id/notifications", method: "GET", handler: h(notifications.GET), roles: ALL_ROLES },
  { name: "GET /queue/locations", method: "GET", handler: h(queueLocations.GET), roles: ["OPERATOR", "SERVICE_PROVIDER"] },
  { name: "GET /queue/my", method: "GET", handler: h(my.GET), roles: ["USER"] },
  { name: "POST /locations", method: "POST", handler: h(locations.POST), roles: ["SERVICE_PROVIDER"] },
  { name: "PATCH /locations/:id", method: "PATCH", handler: h(location.PATCH), roles: ["SERVICE_PROVIDER"] },
  { name: "DELETE /locations/:id", method: "DELETE", handler: h(location.DELETE), roles: ["SERVICE_PROVIDER"] },
];

/** A role the route accepts, to get past sign-in; USER for `any`. */
function allowedRole(c: RouteCase): Role {
  return Array.isArray(c.roles) ? (c.roles[0] as Role) : "USER";
}

async function bearer(role: Role): Promise<string> {
  const { token } = await signAccessToken({ sub: SUB, email: "decl@example.com", role });
  return `Bearer ${token}`;
}

/**
 * Calls the route with a body that isn't JSON and no `locationId`, so a request past the limit
 * stops at validation or, where it would reach the database, at the stubbed `getPrisma` (which
 * throws). Either way it is not a 429.
 */
async function call(c: RouteCase, authorization?: string): Promise<Response | "threw"> {
  const headers: Record<string, string> = { "cf-connecting-ip": IP, "content-type": "application/json" };
  if (authorization) headers.authorization = authorization;
  const request = new Request("http://localhost/api/v1/x", {
    method: c.method,
    headers,
    ...(c.method === "GET" ? {} : { body: "not json" }),
  });
  try {
    return await c.handler(request, { params: Promise.resolve(PARAMS) });
  } catch {
    return "threw";
  }
}

const statusOf = (r: Response | "threw") => (r === "threw" ? "threw" : r.status);

describe("route declarations (QM-190)", () => {
  it("every route but the health checks goes through the pipeline", () => {
    const root = fileURLToPath(new URL(".", import.meta.url));
    const routes = readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith("route.ts") && !file.startsWith("health"))
      .sort();
    // The health checks take no input, sign-in or rate limit, so they have nothing to declare.
    expect(routes).toHaveLength(32);
    for (const file of routes) {
      const source = readFileSync(join(root, file), "utf8");
      expect({ file, declared: source.includes("defineRoute(") }).toEqual({ file, declared: true });
      // Only `GET /locations?mine=true` checks a session itself: it needs one only with `mine=true`.
      const handRolledAuth = /requireRole\(/.test(source) || (/requireAuth\(/.test(source) && file !== join("locations", "route.ts"));
      expect({ file, handRolledAuth }).toEqual({ file, handRolledAuth: false });
    }
  });

  beforeEach(() => {
    resetRateLimiterForTests();
    vi.spyOn(prismaModule, "getPrisma").mockImplementation(() => {
      throw new Error("no database in this test");
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  for (const c of cases) {
    describe(c.name, () => {
      if (c.roles !== "public") {
        it("answers 401 without a session", async () => {
          const res = await call(c);
          expect(statusOf(res)).toBe(401);
        });
      }

      if (Array.isArray(c.roles)) {
        const roles = c.roles;
        const refused = ALL_ROLES.filter((role) => !roles.includes(role));
        if (refused.length > 0) {
          it(`answers 403 for ${refused.join(", ")}`, async () => {
            for (const role of refused) {
              const res = (await call(c, await bearer(role))) as Response;
              expect(res.status).toBe(403);
              expect(await res.json()).toMatchObject({ error: { code: "FORBIDDEN" } });
            }
          });
        }
      }

      const limit = c.limit;
      if (!limit) {
        it("has no rate limit of its own", async () => {
          const authorization = c.roles === "public" ? undefined : await bearer(allowedRole(c));
          for (let i = 0; i < 3; i++) expect(statusOf(await call(c, authorization))).not.toBe(429);
        });
        return;
      }

      it(`allows ${limit.budget} a window on its key, then answers 429`, async () => {
        vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-18T10:00:00.000Z") });
        const authorization = async () => (c.roles === "public" ? undefined : bearer(allowedRole(c)));

        // The route's own call opens the bucket, so it sets the window.
        expect(statusOf(await call(c, await authorization()))).not.toBe(429);
        for (let i = 1; i < limit.budget - 1; i++) checkRateLimit(limit.key, limit.budget, limit.windowMs);
        expect(statusOf(await call(c, await authorization()))).not.toBe(429);

        const refused = (await call(c, await authorization())) as Response;
        expect(refused.status).toBe(429);
        expect(await refused.json()).toEqual({ error: { code: "RATE_LIMITED", message: limit.message } });

        // Over the limit, a caller without a session sees the limit first only where it is per IP.
        const anonymous = await call(c);
        expect(statusOf(anonymous)).toBe(limit.before === "auth" ? 429 : c.roles === "public" ? 429 : 401);

        vi.advanceTimersByTime(limit.windowMs - 1);
        expect(statusOf(await call(c, await authorization()))).toBe(429);
        vi.advanceTimersByTime(1);
        expect(statusOf(await call(c, await authorization()))).not.toBe(429);
      });

      if (Array.isArray(c.roles) && c.roles.length < ALL_ROLES.length) {
        it(limit.before === "auth" ? "checks the limit before the role" : "checks the role before the limit", async () => {
          for (let i = 0; i < limit.budget; i++) checkRateLimit(limit.key, limit.budget, limit.windowMs);
          const wrongRole = ALL_ROLES.find((role) => !(c.roles as readonly Role[]).includes(role)) as Role;
          const res = await call(c, await bearer(wrongRole));
          expect(statusOf(res)).toBe(limit.before === "auth" ? 429 : 403);
        });
      }
    });
  }
});
