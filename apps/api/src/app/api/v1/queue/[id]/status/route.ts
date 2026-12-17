import { NextResponse } from "next/server";
import { type QueueStatusUpdateRequest, QueueStatusUpdateRequestSchema } from "@qm/shared";
import { apiError } from "@/lib/http";
import { getPrisma } from "@/lib/prisma";
import { verifyLocationStaffAccess } from "@/lib/queue/access";
import { findEntryToMove, moveEntry } from "@/lib/queue/lifecycle";
import { defineRoute, type RouteInput } from "@/lib/route/pipeline";
import type { ServiceLocation } from "../../../../../../../generated/prisma/client";

type EntryToMove = NonNullable<Awaited<ReturnType<typeof findEntryToMove>>>;

export const PATCH = defineRoute({
  roles: ["OPERATOR", "SERVICE_PROVIDER"],
  rateLimit: { by: "user+ip", prefix: "queue-status", limit: 60, windowMs: 60_000, message: "Too many status update requests" },
  params: ["id"],
  body: QueueStatusUpdateRequestSchema,
  access: {
    // QM-130: an entry at a location the caller can't manage answers like an unknown entry.
    // Accepted residual risk: an unknown entry takes one query fewer. Entry ids are unguessable
    // cuids and this route is rate-limited, so the timing difference isn't worth closing.
    notFound: "ENTRY_NOT_FOUND",
    load: async ({ user, params }) => {
      const prisma = getPrisma();
      const existing = await findEntryToMove(prisma, params.id);
      if (!existing) return null;
      const access = await verifyLocationStaffAccess(prisma, user, existing.locationId);
      return access.ok ? { existing, location: access.location } : null;
    },
  },
  handler: changeStatus,
});

async function changeStatus({
  user,
  body,
  resource: { existing, location },
}: RouteInput<QueueStatusUpdateRequest, { existing: EntryToMove; location: ServiceLocation }>) {
  const prisma = getPrisma();
  const moved = await moveEntry(prisma, existing, location, body, user.sub);
  if (!moved.ok) return apiError(moved.status, moved.code, moved.message);

  const updated = moved.entry;
  return NextResponse.json(
    {
      entry: {
        id: updated.id,
        locationId: updated.locationId,
        locationName: location.name,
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
