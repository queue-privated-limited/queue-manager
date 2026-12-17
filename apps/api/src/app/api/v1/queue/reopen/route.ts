import { NextResponse } from "next/server";
import { getPrisma } from "@/lib/prisma";
import { reopenQueueDay, toLocationDto } from "@/lib/queue/dayClose";
import { queueDayRoute } from "@/lib/route/declarations";
import { publishQueueUpdate } from "@/lib/queue/events";
import { defineRoute, type RouteInput } from "@/lib/route/pipeline";
import type { ServiceLocation } from "../../../../../../generated/prisma/client";

/** Reopen after a Close day (QM-67), so closing by mistake never locks a clinic out. */
export const POST = defineRoute({ ...queueDayRoute, handler: reopenDay });

async function reopenDay({ user, resource }: RouteInput<unknown, ServiceLocation>) {
  const prisma = getPrisma();
  const location = await reopenQueueDay(prisma, resource, user.sub);
  publishQueueUpdate(location.id, "status");

  return NextResponse.json({ location: toLocationDto(location) }, { status: 200 });
}
