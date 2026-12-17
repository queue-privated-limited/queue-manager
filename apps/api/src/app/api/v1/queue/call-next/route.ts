import { NextResponse } from "next/server";
import { CallNextRequestSchema } from "@qm/shared";
import { requireRole } from "@/lib/auth/rbac";
import { apiError, parseJsonBody } from "@/lib/http";
import { getPrisma } from "@/lib/prisma";
import { verifyLocationStaffAccess } from "@/lib/queue/access";
import { callNext } from "@/lib/queue/lifecycle";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

export async function POST(request: Request) {
  const auth = await requireRole(request, ["OPERATOR", "SERVICE_PROVIDER"]);
  if (!auth.ok) return auth.response;

  const ip = getClientIp(request);
  const limit = checkRateLimit(`queue-call-next:${auth.user.sub}:${ip}`, 60, 60_000);
  if (!limit.allowed) {
    return apiError(429, "RATE_LIMITED", "Too many call-next requests");
  }

  const body = await parseJsonBody(request, CallNextRequestSchema);
  if (!body.ok) return body.response;

  const prisma = getPrisma();
  const access = await verifyLocationStaffAccess(
    prisma,
    auth.user,
    body.data.locationId,
  );
  if (!access.ok) return access.response;

  const called = await callNext(prisma, access.location, auth.user.sub);
  if (!called.ok) return apiError(called.status, called.code, called.message);

  const entry = called.entry;
  return NextResponse.json(
    {
      entry: {
        id: entry.id,
        locationId: entry.locationId,
        locationName: access.location.name,
        patientName: entry.patientName,
        gender: entry.gender,
        age: entry.age,
        tokenNumber: entry.tokenNumber,
        queueDate: entry.queueDate.toISOString().slice(0, 10),
        entryType: entry.entryType,
        status: entry.status,
        positionAhead: 0,
        notes: entry.notes,
        notifiedAt: entry.notifiedAt ? entry.notifiedAt.toISOString() : null,
        completedAt: entry.completedAt ? entry.completedAt.toISOString() : null,
        createdAt: entry.createdAt.toISOString(),
      },
    },
    { status: 200 },
  );
}
