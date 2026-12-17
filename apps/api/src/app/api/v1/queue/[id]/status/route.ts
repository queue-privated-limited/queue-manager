import { NextResponse } from "next/server";
import { QueueStatusUpdateRequestSchema } from "@qm/shared";
import { requireRole } from "@/lib/auth/rbac";
import { apiError, parseJsonBody } from "@/lib/http";
import { getPrisma } from "@/lib/prisma";
import { toQueueEntryDto } from "@/lib/queue/entryDto";
import { verifyLocationStaffAccess } from "@/lib/queue/access";
import { findEntryToMove, moveEntry } from "@/lib/queue/lifecycle";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function PATCH(request: Request, context: RouteContext) {
  const auth = await requireRole(request, ["OPERATOR", "SERVICE_PROVIDER"]);
  if (!auth.ok) return auth.response;

  const ip = getClientIp(request);
  const limit = checkRateLimit(`queue-status:${auth.user.sub}:${ip}`, 60, 60_000);
  if (!limit.allowed) {
    return apiError(429, "RATE_LIMITED", "Too many status update requests");
  }

  const body = await parseJsonBody(request, QueueStatusUpdateRequestSchema);
  if (!body.ok) return body.response;

  const { id } = await context.params;
  const prisma = getPrisma();

  const existing = await findEntryToMove(prisma, id);
  if (!existing) {
    return apiError(404, "ENTRY_NOT_FOUND", "Queue entry not found");
  }

  const access = await verifyLocationStaffAccess(
    prisma,
    auth.user,
    existing.locationId,
  );
  // QM-130: an entry at a location the caller can't manage answers like an unknown entry.
  // Accepted residual risk: an unknown entry takes one query fewer. Entry ids are unguessable
  // cuids and this route is rate-limited (above), so the timing difference isn't worth closing.
  if (!access.ok) {
    return apiError(404, "ENTRY_NOT_FOUND", "Queue entry not found");
  }

  const moved = await moveEntry(prisma, existing, access.location, body.data, auth.user.sub);
  if (!moved.ok) return apiError(moved.status, moved.code, moved.message);

  const updated = moved.entry;
  return NextResponse.json(
    {
      entry: toQueueEntryDto("deskAction", updated, { locationName: access.location.name, positionAhead: 0 }),
    },
    { status: 200 },
  );
}
