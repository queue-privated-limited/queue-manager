import { NextResponse } from "next/server";
import { CreateLocationRequestSchema } from "@qm/shared";
import { requireAuth, requireRole } from "@/lib/auth/rbac";
import { apiError, parseJsonBody } from "@/lib/http";
import { getPrisma } from "@/lib/prisma";
import { LOCATION_SELECT, toLocationDto } from "@/lib/queue/dayClose";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const openOnly = url.searchParams.get("openOnly") === "true";
  const mine = url.searchParams.get("mine") === "true";
  const rawLimit = url.searchParams.get("limit");
  const parsedLimit = rawLimit && rawLimit.trim() !== "" ? Number(rawLimit) : 20;
  const limit = Number.isFinite(parsedLimit)
    ? Math.min(Math.max(Math.trunc(parsedLimit), 1), 100)
    : 20;

  let organizationId = url.searchParams.get("organizationId") || undefined;

  if (mine) {
    const auth = await requireAuth(request);
    if (!auth.ok) return auth.response;
    if (!auth.user.organizationId) {
      return apiError(403, "FORBIDDEN", "No organization associated with account");
    }
    organizationId = auth.user.organizationId;
  }

  const prisma = getPrisma();
  const rows = await prisma.serviceLocation.findMany({
    where: {
      deletedAt: null,
      ...(openOnly ? { isQueueOpen: true } : {}),
      ...(organizationId ? { organizationId } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: limit,
    select: LOCATION_SELECT,
  });
  // QM-67: closed with "Close day" counts as not open for today. Whether that still applies
  // depends on each location's time zone, so it is checked here rather than in the query.
  const locations = rows.map((row) => toLocationDto(row)).filter((l) => !openOnly || !l.closedForToday);

  return NextResponse.json({ locations }, { status: 200 });
}

export async function POST(request: Request) {
  const auth = await requireRole(request, ["SERVICE_PROVIDER"]);
  if (!auth.ok) return auth.response;

  if (!auth.user.organizationId) {
    return apiError(
      403,
      "FORBIDDEN",
      "Service provider must belong to an organization",
    );
  }

  const body = await parseJsonBody(request, CreateLocationRequestSchema);
  if (!body.ok) return body.response;

  const prisma = getPrisma();
  const organizationId = auth.user.organizationId;

  const location = await prisma.$transaction(async (tx) => {
    const created = await tx.serviceLocation.create({
      data: {
        organizationId,
        name: body.data.name,
        address: body.data.address ?? null,
        timezone: body.data.timezone,
        isQueueOpen: body.data.isQueueOpen,
        notifyThreshold: body.data.notifyThreshold,
      },
      select: LOCATION_SELECT,
    });

    await tx.auditLog.create({
      data: {
        actorId: auth.user.sub,
        action: "LOCATION_CREATED",
        entityType: "ServiceLocation",
        entityId: created.id,
        metadata: { name: created.name, organizationId },
      },
    });

    return created;
  });

  return NextResponse.json({ location: toLocationDto(location) }, { status: 201 });
}
