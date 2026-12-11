import { NextResponse } from "next/server";
import { JoinQueueRequestSchema, normalizePhone } from "@qm/shared";
import { requireRole } from "@/lib/auth/rbac";
import { apiError, parseJsonBody } from "@/lib/http";
import { getPrisma } from "@/lib/prisma";
import { allocateQueueEntry } from "@/lib/queue/token";
import { publishQueueUpdate } from "@/lib/queue/events";
import { notifyTurnApproachingAfterResponse } from "@/lib/notifications/after-response";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

export async function POST(request: Request) {
  const ip = getClientIp(request);
  const rl = checkRateLimit(`queue:join:${ip}`, 30, 60_000);
  if (!rl.allowed) {
    return apiError(429, "RATE_LIMITED", "Too many queue join attempts");
  }

  const auth = await requireRole(request, ["USER"]);
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(request, JoinQueueRequestSchema);
  if (!body.ok) return body.response;

  const prisma = getPrisma();
  const user = await prisma.user.findUnique({
    where: { id: auth.user.sub },
    select: { id: true, name: true, phone: true, deletedAt: true },
  });

  if (!user || user.deletedAt) {
    return apiError(401, "UNAUTHORIZED", "User account not found");
  }

  // body.data.phoneNumber is already E.164 (PhoneSchema). A stored phone may predate E.164
  // validation (QM-33), so normalize it too, and never send an invalid one to the SMS provider.
  if (!body.data.phoneNumber && !user.phone) {
    return apiError(
      400,
      "PHONE_REQUIRED",
      "A phone number is required to join a queue",
    );
  }
  const phoneNumber = body.data.phoneNumber ?? normalizePhone(user.phone ?? "");
  if (!phoneNumber) {
    return apiError(
      400,
      "PHONE_INVALID",
      "Your saved phone number isn't valid. Update it on the Profile tab, then join again.",
    );
  }

  const result = await allocateQueueEntry(prisma, {
    locationId: body.data.locationId,
    userId: user.id,
    patientName: user.name,
    phoneNumber,
    smsConsent: body.data.smsConsent,
    entryType: "ONLINE",
    // QM-152: scoped to the account, like walk-in keys are to the staff member. The column is
    // unique across all entries, so a raw key would answer 409 to anyone sending a key another
    // account already used, revealing that it exists.
    idempotencyKey: `join:${user.id}:${body.data.idempotencyKey}`,
    actorId: user.id,
    // QM-81: only approved clinics can be joined by visitors.
    visitorJoin: true,
  });

  if (!result.ok) {
    return apiError(result.status, result.code, result.message, result.details);
  }

  if (!result.replayed) {
    publishQueueUpdate(result.entry.locationId, "joined");
    notifyTurnApproachingAfterResponse(
      prisma,
      result.entry.locationId,
      result.entry.queueDate,
    );
  }

  return NextResponse.json(
    {
      entry: {
        id: result.entry.id,
        locationId: result.entry.locationId,
        locationName: result.entry.locationName,
        patientName: result.entry.patientName,
        tokenNumber: result.entry.tokenNumber,
        queueDate: result.entry.queueDate.toISOString().slice(0, 10),
        entryType: result.entry.entryType,
        status: result.entry.status,
        positionAhead: result.positionAhead,
        notifiedAt: result.entry.notifiedAt?.toISOString() ?? null,
        createdAt: result.entry.createdAt.toISOString(),
      },
    },
    { status: result.replayed ? 200 : 201 },
  );
}
