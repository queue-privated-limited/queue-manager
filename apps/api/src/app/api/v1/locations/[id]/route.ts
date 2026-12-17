import { NextResponse } from "next/server";
import { expireLocationEntries } from "@/lib/queue/expire";
import { publishQueueUpdate } from "@/lib/queue/events";
import { type UpdateLocationRequest, UpdateLocationRequestSchema } from "@qm/shared";
import { notifyFounderOfLocationChangeAfterResponse } from "@/lib/email/founderReview";
import { LOCATION_CHANGE_ACTIONS, monitoredChanges } from "@/lib/locations/monitoredChanges";
import { VISITOR_VISIBLE_LOCATION } from "@/lib/locations/visibility";
import { getPrisma } from "@/lib/prisma";
import { ownedLocationAccess } from "@/lib/route/declarations";
import { LOCATION_SELECT, toLocationDto } from "@/lib/queue/dayClose";
import { defineRoute, type PublicRouteInput, type RouteInput } from "@/lib/route/pipeline";
import type { ServiceLocation } from "../../../../../../generated/prisma/client";

type VisibleLocation = NonNullable<Awaited<ReturnType<typeof findVisibleLocation>>>;

function findVisibleLocation(id: string) {
  return getPrisma().serviceLocation.findFirst({
    where: { id, ...VISITOR_VISIBLE_LOCATION },
    select: LOCATION_SELECT,
  });
}

/**
 * Public (no sign-in). QM-81: a location of a clinic that isn't approved answers exactly like an
 * unknown id. Staff read their own locations through `/queue/locations` and `mine=true`.
 */
export const GET = defineRoute({
  roles: "public",
  params: ["id"],
  access: { notFound: "LOCATION_NOT_FOUND", load: ({ params }) => findVisibleLocation(params.id) },
  handler: readLocation,
});

function readLocation({ resource: location }: PublicRouteInput<undefined, VisibleLocation>) {
  return NextResponse.json({ location: toLocationDto(location) }, { status: 200 });
}

export const PATCH = defineRoute({
  roles: ["SERVICE_PROVIDER"],
  params: ["id"],
  body: UpdateLocationRequestSchema,
  // QM-130: another clinic's location answers like an unknown one.
  access: ownedLocationAccess,
  handler: updateLocation,
});

async function updateLocation({
  user,
  params: { id },
  body,
  resource: existing,
}: RouteInput<UpdateLocationRequest, ServiceLocation, "id">) {
  const prisma = getPrisma();

  const changes = monitoredChanges(existing, body);
  const location = await prisma.$transaction(async (tx) => {
    const updated = await tx.serviceLocation.update({
      where: { id },
      data: {
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.address !== undefined
          ? { address: body.address }
          : {}),
        ...(body.timezone !== undefined
          ? { timezone: body.timezone }
          : {}),
        ...(body.isQueueOpen !== undefined
          ? { isQueueOpen: body.isQueueOpen }
          : {}),
        ...(body.notifyThreshold !== undefined
          ? { notifyThreshold: body.notifyThreshold }
          : {}),
      },
      select: LOCATION_SELECT,
    });

    await tx.auditLog.create({
      data: {
        actorId: user.sub,
        action: "LOCATION_UPDATED",
        entityType: "ServiceLocation",
        entityId: updated.id,
        metadata: body,
      },
    });
    // QM-81: each change to what describes the location to visitors gets its own row, with the
    // value it replaced (lib/locations/monitoredChanges.ts).
    for (const change of changes) {
      await tx.auditLog.create({
        data: {
          actorId: user.sub,
          action: LOCATION_CHANGE_ACTIONS[change.field],
          entityType: "ServiceLocation",
          entityId: updated.id,
          metadata: { organizationId: existing.organizationId, field: change.field, from: change.from, to: change.to },
        },
      });
    }

    return updated;
  });

  // QM-81: in an approved clinic the change is visible at once (accepted risk), so the founder is
  // told after the response.
  if (changes.length > 0) {
    notifyFounderOfLocationChangeAfterResponse(prisma, { locationId: id, change: "UPDATED", changes });
  }
  return NextResponse.json({ location: toLocationDto(location) }, { status: 200 });
}

export const DELETE = defineRoute({
  roles: ["SERVICE_PROVIDER"],
  params: ["id"],
  // QM-130: another clinic's location answers like an unknown one.
  access: ownedLocationAccess,
  handler: deleteLocation,
});

async function deleteLocation({ user, params: { id } }: RouteInput<unknown, ServiceLocation, "id">) {
  const prisma = getPrisma();

  const { expired } = await prisma.$transaction(async (tx) => {
    await tx.serviceLocation.update({
      where: { id },
      data: { deletedAt: new Date(), isQueueOpen: false },
    });
    await tx.auditLog.create({
      data: {
        actorId: user.sub,
        action: "LOCATION_DELETED",
        entityType: "ServiceLocation",
        entityId: id,
      },
    });
    // QM-62: nobody can be served at a deleted location; close out its active tickets atomically.
    return expireLocationEntries(tx, id);
  });
  if (expired > 0) publishQueueUpdate(id, "status");

  return NextResponse.json({ deleted: true }, { status: 200 });
}
