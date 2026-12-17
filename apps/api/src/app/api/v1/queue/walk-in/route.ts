import { NextResponse } from "next/server";
import { WalkInRequestSchema } from "@qm/shared";
import { requireRole } from "@/lib/auth/rbac";
import { apiError, parseJsonBody } from "@/lib/http";
import { getPrisma } from "@/lib/prisma";
import { toQueueEntryDto } from "@/lib/queue/entryDto";
import { verifyLocationStaffAccess } from "@/lib/queue/access";
import { allocateQueueEntry } from "@/lib/queue/token";
import { publishQueueUpdate } from "@/lib/queue/events";
import { notifyTurnApproachingAfterResponse } from "@/lib/notifications/after-response";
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
    // No phone: stored as "" (the column is required; account deletion uses the same convention).
    phoneNumber: body.data.phoneNumber ?? "",
    smsConsent: body.data.smsConsent,
    entryType: "WALK_IN",
    actorId: auth.user.sub,
    // Scoped to the staff member, so two desks can't collide on a key.
    idempotencyKey: body.data.idempotencyKey ? `walkin:${auth.user.sub}:${body.data.idempotencyKey}` : null,
    // Only clients that send a key (QM-65 and later) can show the warning and its override; older
    // desks keep working as before.
    checkDuplicatePhone: Boolean(body.data.idempotencyKey) && !body.data.allowDuplicatePhone,
  });

  if (!result.ok) {
    return apiError(result.status, result.code, result.message, result.details);
  }

  // A replayed retry changed nothing, so there's nothing to publish or dispatch.
  if (!result.replayed) {
    publishQueueUpdate(result.entry.locationId, "walkin");
    notifyTurnApproachingAfterResponse(
      prisma,
      result.entry.locationId,
      result.entry.queueDate,
    );
  }

  return NextResponse.json(
    {
      entry: toQueueEntryDto("desk", result.entry, {
        locationName: result.entry.locationName,
        positionAhead: result.positionAhead,
      }),
    },
    { status: result.replayed ? 200 : 201 },
  );
}
