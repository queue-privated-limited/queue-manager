import { NextResponse } from "next/server";
import { QueueDayRequestSchema } from "@qm/shared";
import { requireRole } from "@/lib/auth/rbac";
import { apiError, parseJsonBody } from "@/lib/http";
import { getPrisma } from "@/lib/prisma";
import { verifyLocationStaffAccess } from "@/lib/queue/access";
import { reopenQueueDay, toLocationDto } from "@/lib/queue/dayClose";
import { publishQueueUpdate } from "@/lib/queue/events";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

/** Reopen after a Close day (QM-67), so closing by mistake never locks a clinic out. */
export async function POST(request: Request) {
  const auth = await requireRole(request, ["OPERATOR", "SERVICE_PROVIDER"]);
  if (!auth.ok) return auth.response;

  const ip = getClientIp(request);
  const limit = checkRateLimit(`queue-day:${auth.user.sub}:${ip}`, 30, 60_000);
  if (!limit.allowed) {
    return apiError(429, "RATE_LIMITED", "Too many close or reopen requests");
  }

  const body = await parseJsonBody(request, QueueDayRequestSchema);
  if (!body.ok) return body.response;

  const prisma = getPrisma();
  const access = await verifyLocationStaffAccess(prisma, auth.user, body.data.locationId);
  if (!access.ok) return access.response;

  const location = await reopenQueueDay(prisma, access.location, auth.user.sub);
  publishQueueUpdate(location.id, "status");

  return NextResponse.json({ location: toLocationDto(location) }, { status: 200 });
}
