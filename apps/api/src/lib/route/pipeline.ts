import type { NextResponse } from "next/server";
import type { ZodType } from "zod";
import type { Role } from "@qm/shared";
import type { AccessTokenPayload } from "@/lib/auth/jwt";
import { requireAuth, requireRole } from "@/lib/auth/rbac";
import { apiError, type NotFoundCode, notFound, parseJsonBody } from "@/lib/http";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

/**
 * One pipeline for every API route handler (QM-190). A route declares who may call it, its rate
 * limit, its body schema and the resource it acts on; the pipeline runs them in one fixed order and
 * hands the handler only what passed:
 *
 * 1. a rate limit keyed by IP (`by: "ip"`), so a flood is refused before any token is verified;
 * 2. sign-in and role (401 `UNAUTHORIZED`, 403 `FORBIDDEN`);
 * 3. a rate limit keyed by the user (`by: "user"` or `"user+ip"`), which needs step 2;
 * 4. the caller's organization, where the route requires one (403 `FORBIDDEN`);
 * 5. the JSON body (400 `INVALID_JSON` or `VALIDATION_ERROR`);
 * 6. the resource: `access.load` returns it, or `null` when it doesn't exist or isn't the caller's.
 *    Both answer the route's 404 mask, so a caller can't tell an unknown id from someone else's
 *    (QM-130, QM-150);
 * 7. the handler.
 *
 * The app-version check stays in `proxy.ts`, ahead of every route (ADR-005).
 */

/** `public`: no sign-in. `any`: any signed-in account. Otherwise the roles allowed. */
export type RouteRoles = readonly Role[] | "any" | "public";

export interface RateLimitRule {
  /**
   * What the bucket is keyed by: `ip` is checked before sign-in, `user` and `user+ip` after it.
   * The key is `prefix:ip`, `prefix:userId` or `prefix:userId:ip`.
   */
  by: "ip" | "user" | "user+ip";
  prefix: string;
  /** Requests allowed per window. */
  limit: number;
  windowMs: number;
  /** The 429's message. */
  message: string;
}

export interface OrganizationRule {
  /** The 403's message for an account with no organization. */
  forbidden: string;
}

type UserFor<R extends RouteRoles> = R extends "public" ? null : AccessTokenPayload;
type OrganizationFor<O> = O extends OrganizationRule ? string : null;

/** What a handler is given. Everything in it has passed the route's declared checks. */
export interface RouteInput<
  B = undefined,
  A = undefined,
  K extends string = never,
  U extends AccessTokenPayload | null = AccessTokenPayload,
  O extends string | null = null,
> {
  request: Request;
  /** The client IP as the rate limiter keys it (`getClientIp`). */
  ip: string;
  user: U;
  params: Record<K, string>;
  /** The parsed body, when the route declares a schema. */
  body: B;
  /** The caller's organization, when the route requires one. */
  organizationId: O;
  /** What `access.load` returned. */
  resource: A;
}

/** What a public route's handler is given: no user. */
export type PublicRouteInput<B = undefined, A = undefined, K extends string = never> = RouteInput<B, A, K, null>;

/** What `access.load` is given: the input before the resource is known. */
export type AccessInput<B, K extends string, U extends AccessTokenPayload | null, O extends string | null> = Omit<
  RouteInput<B, undefined, K, U, O>,
  "resource"
>;

export interface RouteSpec<
  R extends RouteRoles,
  B,
  A,
  K extends string,
  O extends OrganizationRule | undefined,
> {
  roles: R;
  rateLimit?: R extends "public" ? RateLimitRule & { by: "ip" } : RateLimitRule;
  /** Route params the handler reads, e.g. `["id"]` for `/locations/[id]`. */
  params?: readonly K[];
  organization?: O;
  body?: ZodType<B>;
  access?: {
    /** The answer for a resource that is missing or not the caller's. */
    notFound: NotFoundCode;
    /**
     * The resource, or `null` for a refusal (answered with `notFound`). A `Response` is an answer
     * about the request itself, such as a missing query parameter, given before any lookup: never
     * a refusal, and never an answer that depends on whether the resource exists, which would
     * bypass the mask. A load may have side effects (invite-operator audits a refusal here), so the
     * pipeline calls it exactly once.
     */
    load: (input: AccessInput<NoInfer<B>, NoInfer<K>, UserFor<R>, OrganizationFor<O>>) => Promise<A | null | Response>;
  };
  handler: (input: RouteInput<NoInfer<B>, A, NoInfer<K>, UserFor<R>, OrganizationFor<O>>) => Promise<Response> | Response;
}

/** The handler Next.js calls. */
export type RouteHandler = (
  request: Request,
  context?: { params: Promise<Record<string, string>> },
) => Promise<Response>;

function rateLimitKey(rule: RateLimitRule, ip: string, user: AccessTokenPayload | null): string {
  if (rule.by === "ip") return `${rule.prefix}:${ip}`;
  // Declarations are checked when the route loads, so a user-keyed limit always has a user here.
  const sub = (user as AccessTokenPayload).sub;
  return rule.by === "user" ? `${rule.prefix}:${sub}` : `${rule.prefix}:${sub}:${ip}`;
}

function overLimit(rule: RateLimitRule, ip: string, user: AccessTokenPayload | null): NextResponse | null {
  return checkRateLimit(rateLimitKey(rule, ip, user), rule.limit, rule.windowMs).allowed
    ? null
    : apiError(429, "RATE_LIMITED", rule.message);
}

export function defineRoute<
  const R extends RouteRoles,
  B = undefined,
  A = undefined,
  const K extends string = never,
  O extends OrganizationRule | undefined = undefined,
>(spec: RouteSpec<R, B, A, K, O>): RouteHandler {
  if (spec.roles === "public" && (spec.rateLimit?.by ?? "ip") !== "ip") {
    throw new Error("A public route can only rate-limit by IP");
  }
  if (spec.roles === "public" && spec.organization) {
    throw new Error("A public route has no organization to require");
  }

  type U = UserFor<R>;
  type Org = OrganizationFor<O>;

  const run: RouteHandler = async (request, context) => {
    const ip = getClientIp(request);
    const limit = spec.rateLimit;

    if (limit?.by === "ip") {
      const refused = overLimit(limit, ip, null);
      if (refused) return refused;
    }

    let user: AccessTokenPayload | null = null;
    if (spec.roles !== "public") {
      const auth = spec.roles === "any" ? await requireAuth(request) : await requireRole(request, spec.roles);
      if (!auth.ok) return auth.response;
      user = auth.user;
    }

    if (limit && limit.by !== "ip") {
      const refused = overLimit(limit, ip, user);
      if (refused) return refused;
    }

    let organizationId: string | null = null;
    if (spec.organization) {
      organizationId = user?.organizationId ?? null;
      if (!organizationId) return apiError(403, "FORBIDDEN", spec.organization.forbidden);
    }

    const params = (context ? await context.params : {}) as Record<K, string>;

    let body = undefined as B;
    if (spec.body) {
      const parsed = await parseJsonBody(request, spec.body);
      if (!parsed.ok) return parsed.response;
      body = parsed.data;
    }

    const input = { request, ip, user: user as U, params, body, organizationId: organizationId as Org };

    let resource = undefined as A;
    if (spec.access) {
      const loaded = await spec.access.load(input);
      // `undefined` (a missing return) is a refusal too, so a slip fails closed.
      if (loaded === null || loaded === undefined) return notFound(spec.access.notFound);
      if (loaded instanceof Response) return loaded;
      resource = loaded;
    }

    return spec.handler({ ...input, resource });
  };

  return run;
}
