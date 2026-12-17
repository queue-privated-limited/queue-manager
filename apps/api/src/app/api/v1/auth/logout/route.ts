import { type RefreshRequest, RefreshRequestSchema } from "@qm/shared";
import { hashToken } from "@/lib/auth/password";
import { getPrisma } from "@/lib/prisma";
import { defineRoute, type PublicRouteInput } from "@/lib/route/pipeline";

/**
 * Sign out (QM-82): revoke the presented refresh token so a copy of it stops working, not only the
 * device's. Idempotent: unknown or already-revoked tokens get the same 204, revealing nothing.
 * Access tokens still expire on their own (15 minutes).
 */
export const POST = defineRoute({
  roles: "public",
  rateLimit: { by: "ip", prefix: "auth:logout", limit: 30, windowMs: 60_000, message: "Too many requests" },
  body: RefreshRequestSchema,
  handler: logOut,
});

async function logOut({ body }: PublicRouteInput<RefreshRequest>) {
  await getPrisma().refreshToken.updateMany({
    where: { tokenHash: hashToken(body.refreshToken), revokedAt: null },
    data: { revokedAt: new Date() },
  });
  return new Response(null, { status: 204 });
}
