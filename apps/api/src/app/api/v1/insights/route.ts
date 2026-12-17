import { NextResponse } from "next/server";
import { type InsightsRange, InsightsRangeSchema } from "@qm/shared";
import type { AccessTokenPayload } from "@/lib/auth/jwt";
import { apiError } from "@/lib/http";
import { INSIGHTS_RANGE_DAYS, summarizeInsights } from "@/lib/insights/compute";
import { fetchInsightTotals } from "@/lib/insights/query";
import { getPrisma } from "@/lib/prisma";
import { verifyLocationOwner } from "@/lib/queue/access";
import { defineRoute, type RouteInput } from "@/lib/route/pipeline";

interface InsightsQuery {
  range: InsightsRange;
  /** One of the caller's locations, or `null` for the whole organization. */
  locationId: string | null;
}

export const GET = defineRoute({
  roles: ["SERVICE_PROVIDER"],
  rateLimit: { by: "user+ip", prefix: "insights", limit: 60, windowMs: 60_000, message: "Too many insights requests" },
  organization: { forbidden: "Service provider organization membership required" },
  access: {
    // QM-130: another clinic's location answers like an unknown one.
    notFound: "LOCATION_NOT_FOUND",
    load: async ({ user, request }): Promise<InsightsQuery | Response | null> => {
      const url = new URL(request.url);
      const rawRange = url.searchParams.get("range") ?? "7d";
      const parsedRange = InsightsRangeSchema.safeParse(rawRange);
      if (!parsedRange.success) {
        return apiError(400, "VALIDATION_ERROR", "range must be 7d or 30d");
      }
      const locationId = url.searchParams.get("locationId")?.trim() || null;
      if (locationId && !(await verifyLocationOwner(getPrisma(), user, locationId)).ok) return null;
      return { locationId, range: parsedRange.data };
    },
  },
  handler: viewInsights,
});

async function viewInsights({
  user,
  organizationId,
  resource: { range, locationId },
}: RouteInput<unknown, InsightsQuery, never, AccessTokenPayload, string>) {
  const prisma = getPrisma();
  const totals = await fetchInsightTotals(prisma, {
    organizationId,
    locationId,
    days: INSIGHTS_RANGE_DAYS[range],
  });
  const insights = summarizeInsights(totals, range, locationId);

  await prisma.auditLog.create({
    data: {
      actorId: user.sub,
      action: "INSIGHTS_VIEWED",
      entityType: "Organization",
      entityId: organizationId,
      metadata: {
        range,
        locationId,
      },
    },
  });

  return NextResponse.json({ insights }, { status: 200 });
}
