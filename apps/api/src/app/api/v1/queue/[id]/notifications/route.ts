import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth/rbac";
import { apiError } from "@/lib/http";
import { toNotificationErrorCode } from "@/lib/notifications/errorCodes";
import { getPrisma } from "@/lib/prisma";
import { verifyLocationStaffAccess } from "@/lib/queue/access";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function GET(request: Request, context: RouteContext) {
  const auth = await requireRole(request, [
    "USER",
    "OPERATOR",
    "SERVICE_PROVIDER",
  ]);
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  const prisma = getPrisma();

  const entry = await prisma.queueEntry.findUnique({
    where: { id },
    select: {
      id: true,
      userId: true,
      locationId: true,
    },
  });

  if (!entry) {
    return apiError(404, "ENTRY_NOT_FOUND", "Queue entry not found");
  }

  if (auth.user.role === "USER") {
    // QM-150: another visitor's entry answers exactly like an unknown one, after the same single
    // query, so a visitor can't tell which entry ids exist.
    if (entry.userId !== auth.user.sub) {
      return apiError(404, "ENTRY_NOT_FOUND", "Queue entry not found");
    }
  } else {
    const access = await verifyLocationStaffAccess(
      prisma,
      auth.user,
      entry.locationId,
    );
    // QM-130: an entry at a location the caller can't manage answers like an unknown entry.
    // Accepted residual risk: an unknown entry takes one query fewer. Entry ids are unguessable
    // cuids, so the timing difference isn't worth closing. Unlike the status route, this route
    // has no rate limit of its own.
    if (!access.ok) {
      return apiError(404, "ENTRY_NOT_FOUND", "Queue entry not found");
    }
  }

  const logs = await prisma.notificationLog.findMany({
    where: { queueEntryId: id },
    select: {
      id: true,
      queueEntryId: true,
      channel: true,
      kind: true,
      status: true,
      // QM-161: never `providerMessageId` (a Twilio SID or push id). No screen reads it, so
      // neither the visitor nor staff get it (System-Architecture.md section 3).
      errorMessage: true,
      createdAt: true,
    },
    orderBy: { createdAt: "desc" },
    take: 50,
  });

  return NextResponse.json(
    {
      notifications: logs.map((l) => ({
        id: l.id,
        queueEntryId: l.queueEntryId,
        channel: l.channel,
        kind: l.kind,
        status: l.status,
        // QM-151: only a fixed code, also for older rows that may hold an error's raw text.
        errorMessage: l.errorMessage === null ? null : toNotificationErrorCode(l.errorMessage),
        createdAt: l.createdAt.toISOString(),
      })),
    },
    { status: 200 },
  );
}
