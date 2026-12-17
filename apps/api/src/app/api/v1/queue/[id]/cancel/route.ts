import { NextResponse } from "next/server";
import { apiError } from "@/lib/http";
import { getPrisma } from "@/lib/prisma";
import { toQueueEntryDto } from "@/lib/queue/entryDto";
import { cancelOwnEntry } from "@/lib/queue/lifecycle";
import { defineRoute, type RouteInput } from "@/lib/route/pipeline";

export const POST = defineRoute({
  roles: ["USER"],
  rateLimit: { by: "user+ip", prefix: "queue-cancel", limit: 20, windowMs: 60_000, message: "Too many cancel requests" },
  params: ["id"],
  handler: cancelEntry,
});

async function cancelEntry({ user, params }: RouteInput<unknown, undefined, "id">) {
  // QM-150: another visitor's entry answers like an unknown one. The lifecycle module checks
  // ownership in the cancel's own transaction, so this route declares no access step.
  const cancelled = await cancelOwnEntry(getPrisma(), params.id, user.sub);
  if (!cancelled.ok) return apiError(cancelled.status, cancelled.code, cancelled.message);

  const updated = cancelled.entry;
  return NextResponse.json(
    {
      entry: toQueueEntryDto("cancelled", updated, { locationName: updated.location.name, positionAhead: 0 }),
    },
    { status: 200 },
  );
}
