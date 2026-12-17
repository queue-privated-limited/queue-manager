import { NextResponse } from "next/server";
import { apiError } from "@/lib/http";
import { getPrisma } from "@/lib/prisma";
import { verifyLocationStaffAccess } from "@/lib/queue/access";
import { getLocationQueueDate } from "@/lib/queue/date";
import { toLocationDto } from "@/lib/queue/dayClose";
import { expireStaleEntries } from "@/lib/queue/expire";
import { ACTIVE_QUEUE_STATUSES } from "@qm/shared";
import { defineRoute, type RouteInput } from "@/lib/route/pipeline";
import type { ServiceLocation } from "../../../../../../generated/prisma/client";

export const GET = defineRoute({
  roles: ["OPERATOR", "SERVICE_PROVIDER"],
  rateLimit: { by: "user+ip", prefix: "queue-live", limit: 120, windowMs: 60_000, message: "Too many live queue requests" },
  access: {
    notFound: "LOCATION_NOT_FOUND",
    load: async ({ user, request }) => {
      const locationId = new URL(request.url).searchParams.get("locationId")?.trim();
      if (!locationId) {
        return apiError(
          400,
          "VALIDATION_ERROR",
          "locationId query parameter is required",
        );
      }
      const access = await verifyLocationStaffAccess(getPrisma(), user, locationId);
      return access.ok ? access.location : null;
    },
  },
  handler: liveQueue,
});

async function liveQueue({ resource: location }: RouteInput<unknown, ServiceLocation>) {
  const prisma = getPrisma();
  const locationId = location.id;

  // QM-62: close out earlier queue days before showing today's desk.
  await expireStaleEntries(prisma, location);
  const queueDate = getLocationQueueDate(location.timezone);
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
  const missed = missedRows.map((row) => ({
    id: row.id,
    tokenNumber: row.tokenNumber,
    patientName: row.patientName,
    entryType: row.entryType,
    missedAt: row.updatedAt.toISOString(),
  }));

  const entries = rows.map((row, index) => ({
    id: row.id,
    locationId: row.locationId,
    locationName: location.name,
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
      location: toLocationDto(location),
      queueDate: queueDate.toISOString().slice(0, 10),
      entries,
      missed,
      serverTime,
    },
    { status: 200 },
  );
}
