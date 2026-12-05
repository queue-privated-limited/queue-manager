import { RefreshRequestSchema } from "@qm/shared";
import { hashToken } from "@/lib/auth/password";
import { apiError, parseJsonBody } from "@/lib/http";
import { getPrisma } from "@/lib/prisma";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

/**
 * Sign out (QM-82): revoke the presented refresh token so a copy of it stops working, not only the
 * device's. Idempotent: unknown or already-revoked tokens get the same 204, revealing nothing.
 * Access tokens still expire on their own (15 minutes).
 */
export async function POST(request: Request) {
  const ip = getClientIp(request);
  if (!checkRateLimit(`auth:logout:${ip}`, 30, 60_000).allowed) {
    return apiError(429, "RATE_LIMITED", "Too many requests");
  }

  const body = await parseJsonBody(request, RefreshRequestSchema);
  if (!body.ok) return body.response;

  await getPrisma().refreshToken.updateMany({
    where: { tokenHash: hashToken(body.data.refreshToken), revokedAt: null },
    data: { revokedAt: new Date() },
  });
  return new Response(null, { status: 204 });
}
