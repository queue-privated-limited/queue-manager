import { NextResponse } from "next/server";
import { JoinQueueRequestSchema } from "@qm/shared";
import { requireRole } from "@/lib/auth/rbac";
import { apiError, parseJsonBody } from "@/lib/http";
import { getPrisma } from "@/lib/prisma";
import { allocateQueueEntry } from "@/lib/queue/token";
import { publishQueueUpdate } from "@/lib/queue/events";
import { dispatchTurnApproachingNotifications } from "@/lib/notifications/dispatcher";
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

  const phoneNumber = body.data.phoneNumber ?? user.phone;
  if (!phoneNumber) {
    return apiError(
      400,
      "PHONE_REQUIRED",
      "A phone number is required to join a queue",
    );
  }

  const result = await allocateQueueEntry(prisma, {
    locationId: body.data.locationId,
    userId: user.id,
    patientName: user.name,
    phoneNumber,
    smsConsent: body.data.smsConsent,
    entryType: "ONLINE",
    idempotencyKey: body.data.idempotencyKey,
    actorId: user.id,
  });

  if (!result.ok) {
    return apiError(result.status, result.code, result.message);
  }

  if (!result.replayed) {
    publishQueueUpdate(result.entry.locationId, "joined");
    await dispatchTurnApproachingNotifications(
      prisma,
      result.entry.locationId,
      result.entry.queueDate,
    ).catch(() => undefined);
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
