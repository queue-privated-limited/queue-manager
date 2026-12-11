import { NextResponse } from "next/server";
import { QueueStatusUpdateRequestSchema } from "@qm/shared";
import { requireRole } from "@/lib/auth/rbac";
import { apiError, parseJsonBody } from "@/lib/http";
import { getPrisma } from "@/lib/prisma";
import { verifyLocationStaffAccess } from "@/lib/queue/access";
import { getLocationQueueDate } from "@/lib/queue/date";
import { checkDeskTransition, isDeskCall, isDeskReversal } from "@/lib/queue/transitions";
import { ACTIVE_QUEUE_STATUSES } from "@/lib/queue/token";
import { publishQueueUpdate } from "@/lib/queue/events";
import { notifyCalledAfterResponse, notifyTurnApproachingAfterResponse } from "@/lib/notifications/after-response";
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
      queueDate: true,
      notifiedAt: true,
      updatedAt: true,
      userId: true,
      tokenNumber: true,
      anonymizedAt: true,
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
  // QM-130: an entry at a location the caller can't manage answers like an unknown entry.
  // Accepted residual risk: an unknown entry takes one query fewer. Entry ids are unguessable
  // cuids and this route is rate-limited (above), so the timing difference isn't worth closing.
  if (!access.ok) {
    return apiError(404, "ENTRY_NOT_FOUND", "Queue entry not found");
  }

  // A stale undo (another desk already moved this entry) must not overwrite the newer change.
  if (body.data.expectedStatus && body.data.expectedStatus !== existing.status) {
    return apiError(409, "STATUS_CHANGED", "This entry was changed at another desk");
  }

  const placement = body.data.placement ?? "original";
  const check = checkDeskTransition(existing.status, body.data.status, {
    queueDate: existing.queueDate,
    locationToday: getLocationQueueDate(access.location.timezone),
    completedAt: existing.completedAt,
    // A NO_SHOW entry's last update is the moment it was marked missed. Any other write to a
    // NO_SHOW row would restart the bring-back window; a dedicated missedAt column is the long-term fix.
    missedAt: existing.status === "NO_SHOW" ? existing.updatedAt : null,
    placement,
    now: new Date(),
  });
  if (!check.ok) {
    const messages = {
      INVALID_TRANSITION: `Cannot transition queue entry from ${existing.status} to ${body.data.status}`,
      NOT_TODAY: "Only today's queue can be changed back",
      UNDO_WINDOW_PASSED: "This visit was completed too long ago to reopen",
      BRING_BACK_WINDOW_PASSED: "Missed too long ago to keep their place; add them to the end of the line instead",
    } as const;
    return apiError(409, check.code, messages[check.code]);
  }

  const toEnd = placement === "end";
  // Back to waiting (undo, QM-64): someone already alerted stays NOTIFIED, so their ticket still
  // says their turn is near (the dispatcher alerts each entry only once). Sent to the end of the
  // line, they wait again from scratch and are alerted again when their new turn nears.
  const nextStatus =
    body.data.status === "WAITING" && existing.notifiedAt && !toEnd ? "NOTIFIED" : body.data.status;
  const nextNotes =
    nextStatus === "COMPLETED" && body.data.notes !== undefined
      ? body.data.notes
      : existing.notes;
  // Completing stamps the time; reopening a completed visit (undo, QM-64) clears it.
  const nextCompletedAt =
    nextStatus === "COMPLETED" ? new Date() : existing.status === "COMPLETED" ? null : existing.completedAt;
  const reversal = isDeskReversal(existing.status, body.data.status);
  // QM-68: Start on a waiting ticket is a call; it gets its own time, so the visitor is signalled
  // once per call. The atomic claim below decides which request made it.
  const calledAt = isDeskCall(existing.status, nextStatus) ? new Date() : null;
  // Reactivating a finished entry could give a visitor two live tickets (they may have rejoined).
  const reactivating =
    !ACTIVE_QUEUE_STATUSES.includes(existing.status) && ACTIVE_QUEUE_STATUSES.includes(nextStatus);
  // The visitor deleted their account: their anonymized history can't become a live ticket again.
  if (reactivating && existing.anonymizedAt) {
    return apiError(409, "INVALID_TRANSITION", "This visitor's account was deleted; their entry can't be reopened");
  }

  const readEntry = (tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0]) =>
    tx.queueEntry.findUnique({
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

  type Outcome = { error: "STATUS_CHANGED" | "ALREADY_IN_QUEUE" } | { entry: NonNullable<Awaited<ReturnType<typeof readEntry>>> };
  const outcome: Outcome = await prisma.$transaction(async (tx): Promise<Outcome> => {
    let tokenNumber: number | undefined;
    if (reactivating) {
      // Serialize with joins and token allocation (same lock as allocateQueueEntry).
      await tx.$queryRaw`SELECT id FROM "ServiceLocation" WHERE id = ${existing.locationId} FOR UPDATE`;
      if (existing.userId) {
        const other = await tx.queueEntry.findFirst({
          where: {
            id: { not: id },
            locationId: existing.locationId,
            queueDate: existing.queueDate,
            userId: existing.userId,
            status: { in: ACTIVE_QUEUE_STATUSES },
          },
          select: { id: true },
        });
        if (other) return { error: "ALREADY_IN_QUEUE" };
      }
      if (toEnd) {
        const maxAgg = await tx.queueEntry.aggregate({
          where: { locationId: existing.locationId, queueDate: existing.queueDate },
          _max: { tokenNumber: true },
        });
        tokenNumber = (maxAgg._max.tokenNumber ?? 0) + 1;
      }
    }

    const claimed = await tx.queueEntry.updateMany({
      where: {
        id,
        status: existing.status,
      },
      data: {
        status: nextStatus,
        notes: nextNotes,
        completedAt: nextCompletedAt,
        ...(calledAt ? { calledAt } : {}),
        ...(tokenNumber !== undefined ? { tokenNumber, notifiedAt: null } : {}),
      },
    });

    if (claimed.count === 0) return { error: "STATUS_CHANGED" };

    // The desk's record of who changed what. Insights doesn't read it: the database keeps the
    // visit's call time itself (visitStartedAt, QM-89).
    await tx.auditLog.create({
      data: {
        actorId: auth.user.sub,
        action:
          nextStatus === "CANCELLED"
            ? "QUEUE_ENTRY_REMOVED_BY_STAFF"
            : reversal
              ? "QUEUE_STATUS_REVERSED"
              : "QUEUE_STATUS_UPDATED",
        entityType: "QueueEntry",
        entityId: id,
        metadata: {
          locationId: existing.locationId,
          from: existing.status,
          to: nextStatus,
          ...(nextStatus === "CANCELLED" && body.data.reason ? { reason: body.data.reason } : {}),
          ...(tokenNumber !== undefined
            ? { placement: "end", fromTokenNumber: existing.tokenNumber, tokenNumber }
            : {}),
        },
      },
    });

    const entry = await readEntry(tx);
    return entry ? { entry } : { error: "STATUS_CHANGED" };
  });

  if ("error" in outcome) {
    return outcome.error === "ALREADY_IN_QUEUE"
      ? apiError(409, "ALREADY_IN_QUEUE", "This visitor already has another active ticket here today")
      : apiError(409, "STATUS_CHANGED", "This entry was changed at another desk");
  }
  const updated = outcome.entry;

  publishQueueUpdate(updated.locationId, "status");
  notifyTurnApproachingAfterResponse(
    prisma,
    updated.locationId,
    updated.queueDate,
  );
  if (calledAt) notifyCalledAfterResponse(prisma, updated.id, calledAt);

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
