import { NextResponse } from "next/server";
import { InsightsRangeSchema } from "@qm/shared";
import { requireRole } from "@/lib/auth/rbac";
import { apiError } from "@/lib/http";
import { INSIGHTS_RANGE_DAYS, summarizeInsights } from "@/lib/insights/compute";
import { fetchInsightTotals } from "@/lib/insights/query";
import { getPrisma } from "@/lib/prisma";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

export async function GET(request: Request) {
  const auth = await requireRole(request, ["SERVICE_PROVIDER"]);
  if (!auth.ok) return auth.response;

  const ip = getClientIp(request);
  const limit = checkRateLimit(`insights:${auth.user.sub}:${ip}`, 60, 60_000);
  if (!limit.allowed) {
    return apiError(429, "RATE_LIMITED", "Too many insights requests");
  }

  if (!auth.user.organizationId) {
    return apiError(
      403,
      "FORBIDDEN",
      "Service provider organization membership required",
    );
  }

  const url = new URL(request.url);
  const rawRange = url.searchParams.get("range") ?? "7d";
  const parsedRange = InsightsRangeSchema.safeParse(rawRange);
  if (!parsedRange.success) {
    return apiError(400, "VALIDATION_ERROR", "range must be 7d or 30d");
  }

  const locationId = url.searchParams.get("locationId")?.trim() || null;
  const prisma = getPrisma();

  if (locationId) {
    const loc = await prisma.serviceLocation.findFirst({
      where: { id: locationId, deletedAt: null },
      select: { id: true, organizationId: true },
    });
    if (!loc) {
      return apiError(404, "LOCATION_NOT_FOUND", "Service location not found");
    }
    if (loc.organizationId !== auth.user.organizationId) {
      return apiError(403, "FORBIDDEN", "You do not own this service location");
    }
  }

  const totals = await fetchInsightTotals(prisma, {
    organizationId: auth.user.organizationId,
    locationId,
    days: INSIGHTS_RANGE_DAYS[parsedRange.data],
  });
  const insights = summarizeInsights(totals, parsedRange.data, locationId);

  await prisma.auditLog.create({
    data: {
      actorId: auth.user.sub,
      action: "INSIGHTS_VIEWED",
      entityType: "Organization",
      entityId: auth.user.organizationId,
      metadata: {
        range: parsedRange.data,
        locationId,
      },
    },
  });

  return NextResponse.json({ insights }, { status: 200 });
}
