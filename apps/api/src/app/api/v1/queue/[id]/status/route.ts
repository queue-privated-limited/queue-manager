import { NextResponse } from "next/server";
import { QueueStatusUpdateRequestSchema } from "@qm/shared";
import { requireRole } from "@/lib/auth/rbac";
import { apiError, parseJsonBody } from "@/lib/http";
import { getPrisma } from "@/lib/prisma";
import { verifyLocationStaffAccess } from "@/lib/queue/access";
import { canTransitionDeskStatus } from "@/lib/queue/transitions";
import { publishQueueUpdate } from "@/lib/queue/events";
import { dispatchTurnApproachingNotifications } from "@/lib/notifications/dispatcher";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function PATCH(request: Request, context: RouteContext) {
  const auth = await requireRole(request, ["OPERATOR", "SERVICE_PROVIDER"]);
  if (!auth.ok) return auth.response;

  const ip = getClientIp(request);
  const limit = checkRateLimit(`queue-status:${auth.user.sub}:${ip}`, 60, 60_000);
  if (!limit.allowed) {
    return apiError(429, "RATE_LIMITED", "Too many status update requests");
  }

  const body = await parseJsonBody(request, QueueStatusUpdateRequestSchema);
  if (!body.ok) return body.response;

  const { id } = await context.params;
  const prisma = getPrisma();

  const existing = await prisma.queueEntry.findUnique({
    where: { id },
    select: {
      id: true,
      locationId: true,
      status: true,
      notes: true,
      completedAt: true,
    },
  });

  if (!existing) {
    return apiError(404, "ENTRY_NOT_FOUND", "Queue entry not found");
  }

  const access = await verifyLocationStaffAccess(
    prisma,
    auth.user,
    existing.locationId,
  );
  if (!access.ok) return access.response;

  if (!canTransitionDeskStatus(existing.status, body.data.status)) {
    return apiError(
      409,
      "INVALID_TRANSITION",
      `Cannot transition queue entry from ${existing.status} to ${body.data.status}`,
    );
  }

  const nextStatus = body.data.status;
  const nextNotes =
    nextStatus === "COMPLETED" && body.data.notes !== undefined
      ? body.data.notes
      : existing.notes;
  const nextCompletedAt =
    nextStatus === "COMPLETED" ? new Date() : existing.completedAt;

  const updated = await prisma.$transaction(async (tx) => {
    const claimed = await tx.queueEntry.updateMany({
      where: {
        id,
        status: existing.status,
      },
      data: {
        status: nextStatus,
        notes: nextNotes,
        completedAt: nextCompletedAt,
      },
    });

    if (claimed.count === 0) return null;

    await tx.auditLog.create({
      data: {
        actorId: auth.user.sub,
        action: "QUEUE_STATUS_UPDATED",
        entityType: "QueueEntry",
        entityId: id,
        metadata: {
          locationId: existing.locationId,
          from: existing.status,
          to: nextStatus,
        },
      },
    });

    return tx.queueEntry.findUnique({
      where: { id },
      select: {
        id: true,
        locationId: true,
        patientName: true,
        gender: true,
        age: true,
        tokenNumber: true,
        queueDate: true,
        entryType: true,
        status: true,
        notes: true,
        notifiedAt: true,
        completedAt: true,
        createdAt: true,
      },
    });
  });

  if (!updated) {
    return apiError(
      409,
      "INVALID_TRANSITION",
      "Queue entry status changed concurrently",
    );
  }

  publishQueueUpdate(updated.locationId, "status");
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
        locationName: access.location.name,
        patientName: updated.patientName,
        gender: updated.gender,
        age: updated.age,
        tokenNumber: updated.tokenNumber,
        queueDate: updated.queueDate.toISOString().slice(0, 10),
        entryType: updated.entryType,
        status: updated.status,
        positionAhead: 0,
        notes: updated.notes,
        notifiedAt: updated.notifiedAt ? updated.notifiedAt.toISOString() : null,
        completedAt: updated.completedAt ? updated.completedAt.toISOString() : null,
        createdAt: updated.createdAt.toISOString(),
      },
    },
    { status: 200 },
  );
}
