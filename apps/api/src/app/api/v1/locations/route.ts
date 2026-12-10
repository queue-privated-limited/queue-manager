import { NextResponse } from "next/server";
import { CreateLocationRequestSchema, LocationListQuerySchema } from "@qm/shared";
import { requireAuth, requireRole } from "@/lib/auth/rbac";
import { notifyFounderOfLocationChangeAfterResponse } from "@/lib/email/founderReview";
import { LOCATION_CREATED_ACTION, MONITORED_LOCATION_FIELDS } from "@/lib/locations/monitoredChanges";
import { apiError, parseJsonBody } from "@/lib/http";
import { decodeLocationCursor, listLocations } from "@/lib/locations/list";
import { getPrisma } from "@/lib/prisma";
import { LOCATION_SELECT, toLocationDto } from "@/lib/queue/dayClose";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

/**
 * The list is public, so it is limited per IP address (QM-86). One visitor's debounced search box
 * can send about 170 requests a minute at the very most, and a waiting room shares one address,
 * with every phone re-reading its rows on live updates at most one request every 15 s (QM-102:
 * 4 a minute, so 100 phones send 400), so the limit sits above both.
 */
const LIST_LIMIT_PER_MINUTE = 600;

export async function GET(request: Request) {
  if (!checkRateLimit(`locations-list:${getClientIp(request)}`, LIST_LIMIT_PER_MINUTE, 60_000).allowed) {
    return apiError(429, "RATE_LIMITED", "Too many requests. Try again in a minute.");
  }

  const url = new URL(request.url);
  // Who is asking comes before what they asked: `mine` without a session is 401 whatever else
  // the query holds.
  let ownOrganizationId: string | undefined;
  if (url.searchParams.get("mine") === "true") {
    const auth = await requireAuth(request);
    if (!auth.ok) return auth.response;
    if (!auth.user.organizationId) {
      return apiError(403, "FORBIDDEN", "No organization associated with account");
    }
    ownOrganizationId = auth.user.organizationId;
  }

  const query = LocationListQuerySchema.safeParse(Object.fromEntries(url.searchParams));
  if (!query.success) {
    return apiError(400, "VALIDATION_ERROR", "Invalid query parameters", query.error.flatten());
  }
  const { q, limit, openOnly } = query.data;

  const cursor = query.data.cursor === undefined ? undefined : decodeLocationCursor(query.data.cursor);
  if (cursor === null) {
    return apiError(400, "VALIDATION_ERROR", "Invalid cursor");
  }

  const organizationId = ownOrganizationId ?? query.data.organizationId;

  // QM-86: search, the open filter (QM-67's closed-for-today included) and the order are all
  // applied in the query, before the page limit.
  // QM-81: visitors see approved clinics only; `mine=true` is the owner's own, under review or not.
  const audience = ownOrganizationId ? "owner" : "visitor";
  const page = await listLocations(getPrisma(), { q, limit, openOnly, organizationId, cursor, audience });
  return NextResponse.json(page, { status: 200 });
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
        action: LOCATION_CREATED_ACTION,
        entityType: "ServiceLocation",
        entityId: created.id,
        // QM-81: what visitors see of it, for the founder's `review-clinics list`.
        metadata: { name: created.name, address: created.address, timezone: created.timezone, organizationId },
      },
    });

    return created;
  });

  // QM-81: a new location of an approved clinic is visible at once (accepted risk), so the founder
  // is told after the response; one of a clinic under review is seen when the founder reviews it.
  notifyFounderOfLocationChangeAfterResponse(prisma, {
    locationId: location.id,
    change: "CREATED",
    changes: MONITORED_LOCATION_FIELDS.map((field) => ({ field, from: null, to: location[field] })),
  });
  return NextResponse.json({ location: toLocationDto(location) }, { status: 201 });
}
