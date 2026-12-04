import { NextResponse } from "next/server";
import { WalkInRequestSchema } from "@qm/shared";
import { requireRole } from "@/lib/auth/rbac";
import { apiError, parseJsonBody } from "@/lib/http";
import { getPrisma } from "@/lib/prisma";
import { verifyLocationStaffAccess } from "@/lib/queue/access";
import { allocateQueueEntry } from "@/lib/queue/token";
import { publishQueueUpdate } from "@/lib/queue/events";
import { dispatchTurnApproachingNotifications } from "@/lib/notifications/dispatcher";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

export async function POST(request: Request) {
  const auth = await requireRole(request, ["OPERATOR", "SERVICE_PROVIDER"]);
  if (!auth.ok) return auth.response;

  const ip = getClientIp(request);
  const limit = checkRateLimit(`queue-walkin:${auth.user.sub}:${ip}`, 60, 60_000);
  if (!limit.allowed) {
    return apiError(429, "RATE_LIMITED", "Too many walk-in intake requests");
  }

  const body = await parseJsonBody(request, WalkInRequestSchema);
  if (!body.ok) return body.response;

  const prisma = getPrisma();
  const access = await verifyLocationStaffAccess(
    prisma,
    auth.user,
    body.data.locationId,
  );
  if (!access.ok) return access.response;

  const result = await allocateQueueEntry(prisma, {
    locationId: body.data.locationId,
    userId: null,
    patientName: body.data.patientName,
    gender: body.data.gender ?? null,
    age: body.data.age ?? null,
    phoneNumber: body.data.phoneNumber,
    smsConsent: body.data.smsConsent,
    entryType: "WALK_IN",
    actorId: auth.user.sub,
  });

  if (!result.ok) {
    return apiError(result.status, result.code, result.message);
  }

  publishQueueUpdate(result.entry.locationId, "walkin");
  await dispatchTurnApproachingNotifications(
    prisma,
    result.entry.locationId,
    result.entry.queueDate,
  ).catch(() => undefined);

  return NextResponse.json(
    {
      entry: {
        id: result.entry.id,
        locationId: result.entry.locationId,
        locationName: result.entry.locationName,
        patientName: result.entry.patientName,
        gender: result.entry.gender ?? null,
        age: result.entry.age ?? null,
        tokenNumber: result.entry.tokenNumber,
        queueDate: result.entry.queueDate.toISOString().slice(0, 10),
        entryType: result.entry.entryType,
        status: result.entry.status,
        positionAhead: result.positionAhead,
        notifiedAt: result.entry.notifiedAt
          ? result.entry.notifiedAt.toISOString()
          : null,
        createdAt: result.entry.createdAt.toISOString(),
      },
    },
    { status: 201 },
  );
}
