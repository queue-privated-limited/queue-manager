import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth/rbac";
import { apiError } from "@/lib/http";
import { removeOperator } from "@/lib/operators/operators";
import { getPrisma } from "@/lib/prisma";
import { verifyLocationOwner } from "@/lib/queue/access";
import { publishStaffAccessRevoked } from "@/lib/queue/events";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

interface RouteContext {
  params: Promise<{ id: string; userId: string }>;
}

/**
 * Remove an operator from a location the caller owns (QM-67). They are signed out everywhere and
 * lose access to the location at once, including a queue stream they already have open.
 */
export async function DELETE(request: Request, context: RouteContext) {
  const auth = await requireRole(request, ["SERVICE_PROVIDER"]);
  if (!auth.ok) return auth.response;

  const limit = checkRateLimit(`operators:${auth.user.sub}:${getClientIp(request)}`, 60, 60_000);
  if (!limit.allowed) {
    return apiError(429, "RATE_LIMITED", "Too many requests. Wait a minute, then try again.");
  }

  const { id, userId } = await context.params;
  const prisma = getPrisma();
  const access = await verifyLocationOwner(prisma, auth.user, id);
  if (!access.ok) return access.response;

  const removed = await removeOperator(prisma, { actorId: auth.user.sub, locationId: id, userId });
  if (!removed) {
    return apiError(404, "OPERATOR_NOT_FOUND", "This person is not an operator at this location");
  }
  publishStaffAccessRevoked(id, userId);

  return NextResponse.json({ removed: true }, { status: 200 });
}
