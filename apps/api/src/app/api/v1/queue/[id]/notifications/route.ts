import { NextResponse } from "next/server";
import { toNotificationErrorCode } from "@/lib/notifications/errorCodes";
import { getPrisma } from "@/lib/prisma";
import { verifyLocationStaffAccess } from "@/lib/queue/access";
import { defineRoute, type RouteInput } from "@/lib/route/pipeline";

export const GET = defineRoute({
  roles: ["USER", "OPERATOR", "SERVICE_PROVIDER"],
  params: ["id"],
  access: {
    notFound: "ENTRY_NOT_FOUND",
    load: async ({ user, params }) => {
      const prisma = getPrisma();
      const entry = await prisma.queueEntry.findUnique({
        where: { id: params.id },
        select: {
          id: true,
          userId: true,
          locationId: true,
        },
      });
      if (!entry) return null;

      if (user.role === "USER") {
        // QM-150: another visitor's entry answers exactly like an unknown one, after the same
        // single query, so a visitor can't tell which entry ids exist.
        return entry.userId === user.sub ? entry : null;
      }
      // QM-130: an entry at a location the caller can't manage answers like an unknown entry.
      // Accepted residual risk: an unknown entry takes one query fewer. Entry ids are unguessable
      // cuids, so the timing difference isn't worth closing. Unlike the status route, this route
      // has no rate limit of its own.
      const access = await verifyLocationStaffAccess(prisma, user, entry.locationId);
      return access.ok ? entry : null;
    },
  },
  handler: listNotifications,
});

async function listNotifications({ params: { id } }: RouteInput<unknown, { id: string }, "id">) {
  const prisma = getPrisma();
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
