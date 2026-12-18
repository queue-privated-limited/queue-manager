import { NextResponse } from "next/server";
import { WALK_IN_SMS_CONSENT, type WalkInRequest, WalkInRequestSchema } from "@qm/shared";
import { apiError } from "@/lib/http";
import { isSmsConfigured } from "@/lib/notifications/smsConfigured";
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
    // QM-212: no consent is stored while SMS isn't configured; the answer's smsConsent says so.
    // QM-221: nor for any walk-in until QM-215 turns WALK_IN_SMS_CONSENT on (walk-ins: false until QM-215).
    smsConsent: WALK_IN_SMS_CONSENT && body.smsConsent && isSmsConfigured(),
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
