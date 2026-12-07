import { NextResponse } from "next/server";
import { QueueDayRequestSchema } from "@qm/shared";
import { requireRole } from "@/lib/auth/rbac";
import { apiError, parseJsonBody } from "@/lib/http";
import { getPrisma } from "@/lib/prisma";
import { verifyLocationStaffAccess } from "@/lib/queue/access";
import { closeQueueDay, toLocationDto } from "@/lib/queue/dayClose";
import { publishQueueUpdate } from "@/lib/queue/events";
import { expireStaleEntries } from "@/lib/queue/expire";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

/** Close day (QM-67): expire the tickets still waiting today and stop new ones until tomorrow. */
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

  await expireStaleEntries(prisma, access.location); // QM-62: earlier days first
  const { location, expired } = await closeQueueDay(prisma, access.location, auth.user.sub);
  publishQueueUpdate(location.id, "status");

  return NextResponse.json({ location: toLocationDto(location), expired }, { status: 200 });
}
