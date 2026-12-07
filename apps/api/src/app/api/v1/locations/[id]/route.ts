import { NextResponse } from "next/server";
import { expireLocationEntries } from "@/lib/queue/expire";
import { publishQueueUpdate } from "@/lib/queue/events";
import { UpdateLocationRequestSchema } from "@qm/shared";
import { requireRole } from "@/lib/auth/rbac";
import { apiError, parseJsonBody } from "@/lib/http";
import { getPrisma } from "@/lib/prisma";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function GET(_request: Request, context: RouteContext) {
  const { id } = await context.params;
  const prisma = getPrisma();

  const location = await prisma.serviceLocation.findFirst({
    where: { id, deletedAt: null },
    select: {
      id: true,
      organizationId: true,
      name: true,
      address: true,
      timezone: true,
      isQueueOpen: true,
      notifyThreshold: true,
      createdAt: true,
    },
  });

  if (!location) {
    return apiError(404, "LOCATION_NOT_FOUND", "Service location not found");
  }

  return NextResponse.json({ location }, { status: 200 });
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
      select: {
        id: true,
        organizationId: true,
        name: true,
        address: true,
        timezone: true,
        isQueueOpen: true,
        notifyThreshold: true,
        createdAt: true,
      },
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

    return updated;
  });

  return NextResponse.json({ location }, { status: 200 });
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
