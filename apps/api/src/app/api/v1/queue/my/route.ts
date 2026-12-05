import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth/rbac";
import { getPrisma } from "@/lib/prisma";
import { ACTIVE_QUEUE_STATUSES } from "@/lib/queue/token";

export async function GET(request: Request) {
  const auth = await requireRole(request, ["USER"]);
  if (!auth.ok) return auth.response;

  const prisma = getPrisma();
  const entries = await prisma.queueEntry.findMany({
    where: { userId: auth.user.sub },
    orderBy: { createdAt: "desc" },
    take: 20,
    include: {
      location: { select: { name: true } },
    },
  });

  const enriched = await Promise.all(
    entries.map(async (entry) => {
      const isActive = ACTIVE_QUEUE_STATUSES.includes(entry.status);
      const positionAhead = isActive
        ? await prisma.queueEntry.count({
            where: {
              locationId: entry.locationId,
              queueDate: entry.queueDate,
              status: { in: ACTIVE_QUEUE_STATUSES },
              tokenNumber: { lt: entry.tokenNumber },
            },
          })
        : 0;

      return {
        id: entry.id,
        locationId: entry.locationId,
        locationName: entry.location.name,
        patientName: entry.patientName,
        tokenNumber: entry.tokenNumber,
        queueDate: entry.queueDate.toISOString().slice(0, 10),
        entryType: entry.entryType,
        status: entry.status,
        positionAhead,
        smsConsent: entry.smsConsent,
        notifiedAt: entry.notifiedAt?.toISOString() ?? null,
        createdAt: entry.createdAt.toISOString(),
      };
    }),
  );

  return NextResponse.json({ entries: enriched }, { status: 200 });
}
