import { NextResponse } from "next/server";
import { getPrisma } from "@/lib/prisma";
import { toLocationDto } from "@/lib/queue/dayClose";
import { queueDayRoute } from "@/lib/route/declarations";
import { closeDay } from "@/lib/queue/lifecycle";
import { defineRoute, type RouteInput } from "@/lib/route/pipeline";
import type { ServiceLocation } from "../../../../../../generated/prisma/client";

/** Close day (QM-67): expire the tickets still waiting today and stop new ones until tomorrow. */
export const POST = defineRoute({ ...queueDayRoute, handler: closeQueueDay });

async function closeQueueDay({ user, resource }: RouteInput<unknown, ServiceLocation>) {
  const prisma = getPrisma();
  const { location, expired } = await closeDay(prisma, resource, user.sub);

  return NextResponse.json({ location: toLocationDto(location), expired }, { status: 200 });
}
