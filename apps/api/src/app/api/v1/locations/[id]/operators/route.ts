import { NextResponse } from "next/server";
import { listLocationOperators, sweepLapsedInvitesAfterResponse } from "@/lib/operators/operators";
import { getPrisma } from "@/lib/prisma";
import { operatorsRoute } from "@/lib/route/declarations";
import { defineRoute, type RouteInput } from "@/lib/route/pipeline";
import type { ServiceLocation } from "../../../../../../../generated/prisma/client";

/** The operators of a location, for the provider that owns it (QM-67). */
export const GET = defineRoute({ ...operatorsRoute, handler: listOperators });

async function listOperators({ resource: location }: RouteInput<unknown, ServiceLocation, "id">) {
  const prisma = getPrisma();
  sweepLapsedInvitesAfterResponse(prisma);

  return NextResponse.json({ operators: await listLocationOperators(prisma, location) }, { status: 200 });
}
