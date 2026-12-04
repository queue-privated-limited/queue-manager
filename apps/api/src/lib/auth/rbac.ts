import type { NextResponse } from "next/server";
import type { Role } from "@qm/shared";
import { apiError } from "../http";
import { type AccessTokenPayload, verifyAccessToken } from "./jwt";

export type AuthResult =
  | { ok: true; user: AccessTokenPayload }
  | { ok: false; response: NextResponse };

/**
 * Verify `Authorization: Bearer <token>` on incoming requests.
 */
export async function requireAuth(request: Request): Promise<AuthResult> {
  const header = request.headers.get("authorization");
  if (!header || !header.startsWith("Bearer ")) {
    return {
      ok: false,
      response: apiError(401, "UNAUTHORIZED", "Missing or invalid Bearer token"),
    };
  }

  const token = header.slice("Bearer ".length).trim();
  if (!token) {
    return {
      ok: false,
      response: apiError(401, "UNAUTHORIZED", "Empty Bearer token"),
    };
  }

  try {
    const user = await verifyAccessToken(token);
    return { ok: true, user };
  } catch {
    return {
      ok: false,
      response: apiError(401, "UNAUTHORIZED", "Invalid or expired access token"),
    };
  }
}

/**
 * Enforce server-side RBAC for a set of allowed roles.
 */
export async function requireRole(
  request: Request,
  allowedRoles: readonly Role[],
): Promise<AuthResult> {
  const auth = await requireAuth(request);
  if (!auth.ok) return auth;

  if (!allowedRoles.includes(auth.user.role)) {
    return {
      ok: false,
      response: apiError(
        403,
        "FORBIDDEN",
        "Insufficient permissions for this operation",
      ),
    };
  }

  return auth;
}
