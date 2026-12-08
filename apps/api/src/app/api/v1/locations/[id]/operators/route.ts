import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth/rbac";
import { apiError } from "@/lib/http";
import { listLocationOperators, sweepLapsedInvitesAfterResponse } from "@/lib/operators/operators";
import { getPrisma } from "@/lib/prisma";
import { verifyLocationOwner } from "@/lib/queue/access";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

interface RouteContext {
  params: Promise<{ id: string }>;
}

/** The operators of a location, for the provider that owns it (QM-67). */
export async function GET(request: Request, context: RouteContext) {
  const auth = await requireRole(request, ["SERVICE_PROVIDER"]);
  if (!auth.ok) return auth.response;

  const limit = checkRateLimit(`operators:${auth.user.sub}:${getClientIp(request)}`, 60, 60_000);
  if (!limit.allowed) {
    return apiError(429, "RATE_LIMITED", "Too many requests. Wait a minute, then try again.");
  }

  const { id } = await context.params;
  const prisma = getPrisma();
  const access = await verifyLocationOwner(prisma, auth.user, id);
  if (!access.ok) return access.response;
  sweepLapsedInvitesAfterResponse(prisma);

  return NextResponse.json({ operators: await listLocationOperators(prisma, access.location) }, { status: 200 });
}
