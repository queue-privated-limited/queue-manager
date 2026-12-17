import { NextResponse } from "next/server";
import { CallNextRequestSchema, WAITING_QUEUE_STATUSES } from "@qm/shared";
import { requireRole } from "@/lib/auth/rbac";
import { apiError, parseJsonBody } from "@/lib/http";
import { getPrisma } from "@/lib/prisma";
import { verifyLocationStaffAccess } from "@/lib/queue/access";
import { getLocationQueueDate } from "@/lib/queue/date";
import { expireStaleEntries } from "@/lib/queue/expire";
import { publishQueueUpdate } from "@/lib/queue/events";
import { notifyCalledAfterResponse, notifyTurnApproachingAfterResponse } from "@/lib/notifications/after-response";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

export async function POST(request: Request) {
  const auth = await requireRole(request, ["OPERATOR", "SERVICE_PROVIDER"]);
  if (!auth.ok) return auth.response;

  const ip = getClientIp(request);
  const limit = checkRateLimit(`queue-call-next:${auth.user.sub}:${ip}`, 60, 60_000);
  if (!limit.allowed) {
    return apiError(429, "RATE_LIMITED", "Too many call-next requests");
  }

  const body = await parseJsonBody(request, CallNextRequestSchema);
  if (!body.ok) return body.response;

  const prisma = getPrisma();
  const access = await verifyLocationStaffAccess(
    prisma,
    auth.user,
    body.data.locationId,
  );
  if (!access.ok) return access.response;

  await expireStaleEntries(prisma, access.location); // QM-62
  const queueDate = getLocationQueueDate(access.location.timezone);
  const calledAt = new Date();

  const called = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`
      SELECT id FROM "ServiceLocation"
      WHERE id = ${access.location.id}
      FOR UPDATE
    `;

    const nextEntry = await tx.queueEntry.findFirst({
      where: {
        locationId: access.location.id,
        queueDate,
        status: { in: WAITING_QUEUE_STATUSES },
      },
      orderBy: { tokenNumber: "asc" },
      select: {
        id: true,
        status: true,
      },
    });

    if (!nextEntry) {
      return { kind: "empty" as const };
    }

    const claimed = await tx.queueEntry.updateMany({
      where: {
        id: nextEntry.id,
        status: { in: WAITING_QUEUE_STATUSES },
      },
      // QM-68: each call gets its own time, so the visitor is signalled once per call.
      data: { status: "IN_PROGRESS", calledAt },
    });

    if (claimed.count === 0) {
      return { kind: "conflict" as const };
    }

    // The desk's record of who called whom. Insights doesn't read it: the database keeps the
    // visit's call time itself (visitStartedAt, QM-89).
    await tx.auditLog.create({
      data: {
        actorId: auth.user.sub,
        action: "QUEUE_CALLED_NEXT",
        entityType: "QueueEntry",
        entityId: nextEntry.id,
        metadata: {
          locationId: access.location.id,
          from: nextEntry.status,
          to: "IN_PROGRESS",
        },
      },
    });

    const updated = await tx.queueEntry.findUnique({
      where: { id: nextEntry.id },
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

    return updated ? { kind: "ok" as const, entry: updated } : { kind: "empty" as const };
  });

  if (called.kind === "empty") {
    return apiError(404, "NO_WAITING_ENTRIES", "No waiting tokens in queue");
  }
  if (called.kind === "conflict") {
    return apiError(409, "INVALID_TRANSITION", "Next token was claimed concurrently");
  }

  const entry = called.entry;
  publishQueueUpdate(entry.locationId, "call_next");
  notifyTurnApproachingAfterResponse(
    prisma,
    entry.locationId,
    entry.queueDate,
  );
  // Only this request's claim made the call, so "it's your turn" goes out once for it (QM-68).
  notifyCalledAfterResponse(prisma, entry.id, calledAt);

  return NextResponse.json(
    {
      entry: {
        id: entry.id,
        locationId: entry.locationId,
        locationName: access.location.name,
        patientName: entry.patientName,
        gender: entry.gender,
        age: entry.age,
        tokenNumber: entry.tokenNumber,
        queueDate: entry.queueDate.toISOString().slice(0, 10),
        entryType: entry.entryType,
        status: entry.status,
        positionAhead: 0,
        notes: entry.notes,
        notifiedAt: entry.notifiedAt ? entry.notifiedAt.toISOString() : null,
        completedAt: entry.completedAt ? entry.completedAt.toISOString() : null,
        createdAt: entry.createdAt.toISOString(),
      },
    },
    { status: 200 },
  );
}
