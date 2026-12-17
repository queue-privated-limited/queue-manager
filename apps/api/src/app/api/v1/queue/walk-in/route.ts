import { NextResponse } from "next/server";
import { type WalkInRequest, WalkInRequestSchema } from "@qm/shared";
import { apiError } from "@/lib/http";
import { getPrisma } from "@/lib/prisma";
import { staffLocationAccess } from "@/lib/route/declarations";
import { admitEntry } from "@/lib/queue/lifecycle";
import { defineRoute, type RouteInput } from "@/lib/route/pipeline";
import type { ServiceLocation } from "../../../../../../generated/prisma/client";

export const POST = defineRoute({
  roles: ["OPERATOR", "SERVICE_PROVIDER"],
  rateLimit: { by: "user+ip", prefix: "queue-walkin", limit: 60, windowMs: 60_000, message: "Too many walk-in intake requests" },
  body: WalkInRequestSchema,
  access: staffLocationAccess,
  handler: addWalkIn,
});

async function addWalkIn({ user, body }: RouteInput<WalkInRequest, ServiceLocation>) {
  const prisma = getPrisma();
  const result = await admitEntry(prisma, {
    locationId: body.locationId,
    userId: null,
    patientName: body.patientName,
    gender: body.gender ?? null,
    age: body.age ?? null,
    // No phone: stored as "" (the column is required; account deletion uses the same convention).
    phoneNumber: body.phoneNumber ?? "",
    smsConsent: body.smsConsent,
    entryType: "WALK_IN",
    actorId: user.sub,
    // Scoped to the staff member, so two desks can't collide on a key.
    idempotencyKey: body.idempotencyKey ? `walkin:${user.sub}:${body.idempotencyKey}` : null,
    // Only clients that send a key (QM-65 and later) can show the warning and its override; older
    // desks keep working as before.
    checkDuplicatePhone: Boolean(body.idempotencyKey) && !body.allowDuplicatePhone,
  });

  if (!result.ok) {
    return apiError(result.status, result.code, result.message, result.details);
  }

  return NextResponse.json(
    {
      entry: {
        id: result.entry.id,
        locationId: result.entry.locationId,
        locationName: result.entry.locationName,
        patientName: result.entry.patientName,
        gender: result.entry.gender ?? null,
        age: result.entry.age ?? null,
        tokenNumber: result.entry.tokenNumber,
        queueDate: result.entry.queueDate.toISOString().slice(0, 10),
        entryType: result.entry.entryType,
        status: result.entry.status,
        positionAhead: result.positionAhead,
        notifiedAt: result.entry.notifiedAt
          ? result.entry.notifiedAt.toISOString()
          : null,
        createdAt: result.entry.createdAt.toISOString(),
      },
    },
    { status: result.replayed ? 200 : 201 },
  );
}
