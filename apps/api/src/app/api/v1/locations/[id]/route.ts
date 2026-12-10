import { NextResponse } from "next/server";
import { expireLocationEntries } from "@/lib/queue/expire";
import { publishQueueUpdate } from "@/lib/queue/events";
import { UpdateLocationRequestSchema } from "@qm/shared";
import { requireRole } from "@/lib/auth/rbac";
import { notifyFounderOfLocationChangeAfterResponse } from "@/lib/email/founderReview";
import { apiError, parseJsonBody } from "@/lib/http";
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

  const renamed = body.data.name !== undefined && body.data.name !== existing.name;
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
    // QM-81: a rename is what visitors see, so it gets its own row with the name it replaced.
    if (renamed) {
      await tx.auditLog.create({
        data: {
          actorId: auth.user.sub,
          action: "LOCATION_RENAMED",
          entityType: "ServiceLocation",
          entityId: updated.id,
          metadata: { organizationId: existing.organizationId, from: existing.name, to: updated.name },
        },
      });
    }

    return updated;
  });

  // QM-81: a renamed location of an approved clinic is visible at once (accepted risk), so the
  // founder is told after the response.
  if (renamed) {
    notifyFounderOfLocationChangeAfterResponse(prisma, { locationId: id, change: "RENAMED", previousName: existing.name });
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
