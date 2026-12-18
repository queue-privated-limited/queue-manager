import { NextResponse } from "next/server";
import { type JoinQueueRequest, JoinQueueRequestSchema, normalizePhone } from "@qm/shared";
import { apiError } from "@/lib/http";
import { isSmsConfigured } from "@/lib/notifications/smsConfigured";
import { getPrisma } from "@/lib/prisma";
import { toQueueEntryDto } from "@/lib/queue/entryDto";
import { admitEntry } from "@/lib/queue/lifecycle";
import { defineRoute, type RouteInput } from "@/lib/route/pipeline";

export const POST = defineRoute({
  roles: ["USER"],
  // Per IP, before sign-in.
  rateLimit: { by: "ip", prefix: "queue:join", limit: 30, windowMs: 60_000, message: "Too many queue join attempts" },
  body: JoinQueueRequestSchema,
  handler: joinQueue,
});

async function joinQueue({ user: caller, body }: RouteInput<JoinQueueRequest>) {
  const prisma = getPrisma();
  const user = await prisma.user.findUnique({
    where: { id: caller.sub },
    select: { id: true, name: true, phone: true, deletedAt: true },
  });

  if (!user || user.deletedAt) {
    return apiError(401, "UNAUTHORIZED", "User account not found");
  }

  // body.phoneNumber is already E.164 (PhoneSchema). A stored phone may predate E.164
  // validation (QM-33), so normalize it too, and never send an invalid one to the SMS provider.
  if (!body.phoneNumber && !user.phone) {
    return apiError(
      400,
      "PHONE_REQUIRED",
      "A phone number is required to join a queue",
    );
  }
  const phoneNumber = body.phoneNumber ?? normalizePhone(user.phone ?? "");
  if (!phoneNumber) {
    return apiError(
      400,
      "PHONE_INVALID",
      "Your saved phone number isn't valid. Update it on the Profile tab, then join again.",
    );
  }

  const result = await admitEntry(prisma, {
    locationId: body.locationId,
    userId: user.id,
    patientName: user.name,
    phoneNumber,
    // QM-212: no consent is stored while SMS isn't configured; the answer's smsConsent says so.
    smsConsent: body.smsConsent && isSmsConfigured(),
    entryType: "ONLINE",
    // QM-152: scoped to the account, like walk-in keys are to the staff member. The column is
    // unique across all entries, so a raw key would answer 409 to anyone sending a key another
    // account already used, revealing that it exists.
    idempotencyKey: `join:${user.id}:${body.idempotencyKey}`,
    actorId: user.id,
    // QM-81: only approved clinics can be joined by visitors.
    visitorJoin: true,
  });

  if (!result.ok) {
    return apiError(result.status, result.code, result.message, result.details);
  }

  return NextResponse.json(
    {
      entry: toQueueEntryDto("joined", result.entry, {
        locationName: result.entry.locationName,
        positionAhead: result.positionAhead,
      }),
    },
    { status: result.replayed ? 200 : 201 },
  );
}
