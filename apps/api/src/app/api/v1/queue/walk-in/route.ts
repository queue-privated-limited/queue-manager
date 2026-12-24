import { NextResponse } from "next/server";
import { type WalkInRequest, WalkInRequestSchema } from "@qm/shared";
import { apiError } from "@/lib/http";
import { walkInConsentUsable } from "@/lib/notifications/walkInAlerts";
import { getPrisma } from "@/lib/prisma";
import { toQueueEntryDto } from "@/lib/queue/entryDto";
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
    // QM-212, QM-215: consent is stored only where it could be used: a text and a desk code can be
    // sent, to an Indian mobile. The answer's smsConsent says so. It texts nobody by itself: the
    // visitor must also read back a code (POST /queue/{id}/phone/verify/start and /check).
    smsConsent: body.smsConsent && walkInConsentUsable(body.phoneNumber),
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
      entry: toQueueEntryDto("walkedIn", { ...result.entry, gender: result.entry.gender ?? null, age: result.entry.age ?? null }, {
        locationName: result.entry.locationName,
        positionAhead: result.positionAhead,
      }),
    },
    { status: result.replayed ? 200 : 201 },
  );
}
