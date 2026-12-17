import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth/rbac";
import { apiError } from "@/lib/http";
import { getPrisma } from "@/lib/prisma";
import { cancelOwnEntry } from "@/lib/queue/lifecycle";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function POST(request: Request, context: RouteContext) {
  const auth = await requireRole(request, ["USER"]);
  if (!auth.ok) return auth.response;

  const ip = getClientIp(request);
  const limit = checkRateLimit(`queue-cancel:${auth.user.sub}:${ip}`, 20, 60_000);
  if (!limit.allowed) {
    return apiError(429, "RATE_LIMITED", "Too many cancel requests");
  }

  const { id } = await context.params;

  // QM-150: another visitor's entry answers like an unknown one (the module checks ownership).
  const cancelled = await cancelOwnEntry(getPrisma(), id, auth.user.sub);
  if (!cancelled.ok) return apiError(cancelled.status, cancelled.code, cancelled.message);

  const updated = cancelled.entry;
  return NextResponse.json(
    {
      entry: {
        id: updated.id,
        locationId: updated.locationId,
        locationName: updated.location.name,
        queueDate: updated.queueDate.toISOString().slice(0, 10),
        tokenNumber: updated.tokenNumber,
        patientName: updated.patientName,
        entryType: updated.entryType,
        status: updated.status,
        positionAhead: 0,
        createdAt: updated.createdAt.toISOString(),
      },
    },
    { status: 200 },
  );
}
