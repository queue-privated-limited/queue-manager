import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth/rbac";
import { apiError } from "@/lib/http";
import { getPrisma } from "@/lib/prisma";
import { verifyLocationStaffAccess } from "@/lib/queue/access";
import { getLocationQueueDate } from "@/lib/queue/date";
import { expireStaleEntries } from "@/lib/queue/expire";
import { ACTIVE_QUEUE_STATUSES } from "@/lib/queue/token";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

export async function GET(request: Request) {
  const auth = await requireRole(request, ["OPERATOR", "SERVICE_PROVIDER"]);
  if (!auth.ok) return auth.response;

  const ip = getClientIp(request);
  const limit = checkRateLimit(`queue-live:${auth.user.sub}:${ip}`, 120, 60_000);
  if (!limit.allowed) {
    return apiError(429, "RATE_LIMITED", "Too many live queue requests");
  }

  const url = new URL(request.url);
  const locationId = url.searchParams.get("locationId")?.trim();
  if (!locationId) {
    return apiError(
      400,
      "VALIDATION_ERROR",
      "locationId query parameter is required",
    );
  }

  const prisma = getPrisma();
  const access = await verifyLocationStaffAccess(prisma, auth.user, locationId);
  if (!access.ok) return access.response;

  // QM-62: close out earlier queue days before showing today's desk.
  await expireStaleEntries(prisma, access.location);
  const queueDate = getLocationQueueDate(access.location.timezone);
  const rows = await prisma.queueEntry.findMany({
    where: {
      locationId,
      queueDate,
      status: { in: ACTIVE_QUEUE_STATUSES },
    },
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
      notifiedAt: true,
      createdAt: true,
    },
    orderBy: { tokenNumber: "asc" },
    take: 200,
  });

  const entries = rows.map((row, index) => ({
    id: row.id,
    locationId: row.locationId,
    locationName: access.location.name,
    patientName: row.patientName,
    gender: row.gender,
    age: row.age,
    tokenNumber: row.tokenNumber,
    queueDate: row.queueDate.toISOString().slice(0, 10),
    entryType: row.entryType,
    status: row.status,
    positionAhead: index,
    notifiedAt: row.notifiedAt ? row.notifiedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  }));

  return NextResponse.json(
    {
      location: {
        id: access.location.id,
        organizationId: access.location.organizationId,
        name: access.location.name,
        address: access.location.address,
        timezone: access.location.timezone,
        isQueueOpen: access.location.isQueueOpen,
        notifyThreshold: access.location.notifyThreshold,
        createdAt: access.location.createdAt.toISOString(),
      },
      queueDate: queueDate.toISOString().slice(0, 10),
      entries,
    },
    { status: 200 },
  );
}
