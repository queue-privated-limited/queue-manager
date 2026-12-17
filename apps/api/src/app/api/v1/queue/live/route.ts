import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth/rbac";
import { apiError } from "@/lib/http";
import { getPrisma } from "@/lib/prisma";
import { toMissedEntryDto, toQueueDateString, toQueueEntryDto } from "@/lib/queue/entryDto";
import { verifyLocationStaffAccess } from "@/lib/queue/access";
import { getLocationQueueDate } from "@/lib/queue/date";
import { toLocationDto } from "@/lib/queue/dayClose";
import { expireStaleEntries } from "@/lib/queue/expire";
import { ACTIVE_QUEUE_STATUSES } from "@qm/shared";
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
  // QM-73: taken before the reads, so every entry that existed then, listed or not (only 20
  // no-shows are), was created before it. The desk tells a visitor who joined later from one
  // brought back by this time, on the server's clock rather than the device's.
  const serverTime = new Date().toISOString();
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

  // QM-64: today's no-shows, so the desk can bring back a patient who stepped out.
  const missedRows = await prisma.queueEntry.findMany({
    // A deleted visitor's anonymized entry can't come back (QM-64).
    where: { locationId, queueDate, status: "NO_SHOW", anonymizedAt: null },
    select: { id: true, tokenNumber: true, patientName: true, entryType: true, updatedAt: true },
    orderBy: { updatedAt: "desc" },
    take: 20,
  });
  const missed = missedRows.map(toMissedEntryDto);

  const entries = rows.map((row, index) =>
    toQueueEntryDto("desk", row, { locationName: access.location.name, positionAhead: index }),
  );

  return NextResponse.json(
    {
      location: toLocationDto(access.location),
      queueDate: toQueueDateString(queueDate),
      entries,
      missed,
      serverTime,
    },
    { status: 200 },
  );
}
