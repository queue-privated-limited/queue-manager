import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth/rbac";
import { apiError } from "@/lib/http";
import { getPrisma } from "@/lib/prisma";
import { ACTIVE_QUEUE_STATUSES } from "@/lib/queue/token";
import { publishQueueUpdate } from "@/lib/queue/events";
import { dispatchTurnApproachingNotifications } from "@/lib/notifications/dispatcher";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function POST(request: Request, context: RouteContext) {
  const auth = await requireRole(request, ["USER"]);
  if (!auth.ok) return auth.response;

  const ip = getClientIp(request);
  const limit = checkRateLimit(`queue-cancel:${auth.user.sub}:${ip}`, 20, 60_000);
  if (!limit.allowed) {
    return apiError(429, "RATE_LIMITED", "Too many cancel requests");
  }

  const { id } = await context.params;
  const prisma = getPrisma();

  const existing = await prisma.queueEntry.findUnique({
    where: { id },
  });

  if (!existing) {
    return apiError(404, "ENTRY_NOT_FOUND", "Queue entry not found");
  }

  if (existing.userId !== auth.user.sub) {
    return apiError(403, "FORBIDDEN", "You can only cancel your own entry");
  }

  if (!ACTIVE_QUEUE_STATUSES.includes(existing.status)) {
    return apiError(
      409,
      "INVALID_TRANSITION",
      `Cannot cancel queue entry in status ${existing.status}`,
    );
  }

  const updated = await prisma.$transaction(async (tx) => {
    const claimed = await tx.queueEntry.updateMany({
      where: {
        id,
        userId: auth.user.sub,
        status: { in: ACTIVE_QUEUE_STATUSES },
      },
      data: { status: "CANCELLED" },
    });

    if (claimed.count === 0) return null;

    await tx.auditLog.create({
      data: {
        actorId: auth.user.sub,
        action: "QUEUE_ENTRY_CANCELLED",
        entityType: "QueueEntry",
        entityId: id,
      },
    });

    return tx.queueEntry.findUnique({
      where: { id },
      include: { location: { select: { name: true } } },
    });
  });

  if (!updated) {
    return apiError(409, "INVALID_TRANSITION", "Queue entry is no longer active");
  }

  publishQueueUpdate(updated.locationId, "cancelled");
  await dispatchTurnApproachingNotifications(
    prisma,
    updated.locationId,
    updated.queueDate,
  ).catch(() => undefined);

  return NextResponse.json(
    {
      entry: {
        id: updated.id,
        locationId: updated.locationId,
        locationName: updated.location.name,
        queueDate: updated.queueDate.toISOString().slice(0, 10),
        tokenNumber: updated.tokenNumber,
        patientName: updated.patientName,
        entryType: updated.entryType,
        status: updated.status,
        positionAhead: 0,
        createdAt: updated.createdAt.toISOString(),
      },
    },
    { status: 200 },
  );
}
