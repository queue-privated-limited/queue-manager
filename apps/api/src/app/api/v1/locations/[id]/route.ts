import { NextResponse } from "next/server";
import { expireLocationEntries } from "@/lib/queue/expire";
import { publishQueueUpdate } from "@/lib/queue/events";
import { UpdateLocationRequestSchema } from "@qm/shared";
import { requireRole } from "@/lib/auth/rbac";
import { notifyFounderOfLocationChangeAfterResponse } from "@/lib/email/founderReview";
import { apiError, parseJsonBody } from "@/lib/http";
import { LOCATION_CHANGE_ACTIONS, monitoredChanges } from "@/lib/locations/monitoredChanges";
import { VISITOR_VISIBLE_LOCATION } from "@/lib/locations/visibility";
import { getPrisma } from "@/lib/prisma";
import { LOCATION_SELECT, toLocationDto } from "@/lib/queue/dayClose";

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * Public (no sign-in). QM-81: a location of a clinic that isn't approved answers exactly like an
 * unknown id. Staff read their own locations through `/queue/locations` and `mine=true`.
 */
export async function GET(_request: Request, context: RouteContext) {
  const { id } = await context.params;
  const prisma = getPrisma();

  const location = await prisma.serviceLocation.findFirst({
    where: { id, ...VISITOR_VISIBLE_LOCATION },
    select: LOCATION_SELECT,
  });

  if (!location) {
    return apiError(404, "LOCATION_NOT_FOUND", "Service location not found");
  }

  return NextResponse.json({ location: toLocationDto(location) }, { status: 200 });
}

export async function PATCH(request: Request, context: RouteContext) {
  const auth = await requireRole(request, ["SERVICE_PROVIDER"]);
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  const body = await parseJsonBody(request, UpdateLocationRequestSchema);
  if (!body.ok) return body.response;

  const prisma = getPrisma();
  const existing = await prisma.serviceLocation.findFirst({
    where: { id, deletedAt: null },
  });

  if (!existing) {
    return apiError(404, "LOCATION_NOT_FOUND", "Service location not found");
  }

  if (
    !auth.user.organizationId ||
    existing.organizationId !== auth.user.organizationId
  ) {
    return apiError(
      403,
      "FORBIDDEN",
      "You do not own this service location",
    );
  }

  const changes = monitoredChanges(existing, body.data);
  const location = await prisma.$transaction(async (tx) => {
    const updated = await tx.serviceLocation.update({
      where: { id },
      data: {
        ...(body.data.name !== undefined ? { name: body.data.name } : {}),
        ...(body.data.address !== undefined
          ? { address: body.data.address }
          : {}),
        ...(body.data.timezone !== undefined
          ? { timezone: body.data.timezone }
          : {}),
        ...(body.data.isQueueOpen !== undefined
          ? { isQueueOpen: body.data.isQueueOpen }
          : {}),
        ...(body.data.notifyThreshold !== undefined
          ? { notifyThreshold: body.data.notifyThreshold }
          : {}),
      },
      select: LOCATION_SELECT,
    });

    await tx.auditLog.create({
      data: {
        actorId: auth.user.sub,
        action: "LOCATION_UPDATED",
        entityType: "ServiceLocation",
        entityId: updated.id,
        metadata: body.data,
      },
    });
    // QM-81: each change to what describes the location to visitors gets its own row, with the
    // value it replaced (lib/locations/monitoredChanges.ts).
    for (const change of changes) {
      await tx.auditLog.create({
        data: {
          actorId: auth.user.sub,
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

export async function DELETE(request: Request, context: RouteContext) {
  const auth = await requireRole(request, ["SERVICE_PROVIDER"]);
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  const prisma = getPrisma();

  const existing = await prisma.serviceLocation.findFirst({
    where: { id, deletedAt: null },
  });

  if (!existing) {
    return apiError(404, "LOCATION_NOT_FOUND", "Service location not found");
  }

  if (
    !auth.user.organizationId ||
    existing.organizationId !== auth.user.organizationId
  ) {
    return apiError(
      403,
      "FORBIDDEN",
      "You do not own this service location",
    );
  }

  const { expired } = await prisma.$transaction(async (tx) => {
    await tx.serviceLocation.update({
      where: { id },
      data: { deletedAt: new Date(), isQueueOpen: false },
    });
    await tx.auditLog.create({
      data: {
        actorId: auth.user.sub,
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
