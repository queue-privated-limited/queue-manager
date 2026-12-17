import { NextResponse } from "next/server";
import { CallNextRequestSchema } from "@qm/shared";
import { apiError } from "@/lib/http";
import { getPrisma } from "@/lib/prisma";
import { toQueueEntryDto } from "@/lib/queue/entryDto";
import { staffLocationAccess } from "@/lib/route/declarations";
import { callNext } from "@/lib/queue/lifecycle";
import { defineRoute, type RouteInput } from "@/lib/route/pipeline";
import type { ServiceLocation } from "../../../../../../generated/prisma/client";

export const POST = defineRoute({
  roles: ["OPERATOR", "SERVICE_PROVIDER"],
  rateLimit: { by: "user+ip", prefix: "queue-call-next", limit: 60, windowMs: 60_000, message: "Too many call-next requests" },
  body: CallNextRequestSchema,
  access: staffLocationAccess,
  handler: callNextEntry,
});

async function callNextEntry({ user, resource: location }: RouteInput<unknown, ServiceLocation>) {
  const prisma = getPrisma();
  const called = await callNext(prisma, location, user.sub);
  if (!called.ok) return apiError(called.status, called.code, called.message);

  const entry = called.entry;
  return NextResponse.json(
    {
      entry: toQueueEntryDto("deskAction", entry, { locationName: location.name, positionAhead: 0 }),
    },
    { status: 200 },
  );
}
