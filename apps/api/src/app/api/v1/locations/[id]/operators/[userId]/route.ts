import { NextResponse } from "next/server";
import { apiError } from "@/lib/http";
import { removeOperator } from "@/lib/operators/operators";
import { getPrisma } from "@/lib/prisma";
import { operatorsRoute } from "@/lib/route/declarations";
import { publishStaffAccessRevoked } from "@/lib/queue/events";
import { defineRoute, type RouteInput } from "@/lib/route/pipeline";
import type { ServiceLocation } from "../../../../../../../../generated/prisma/client";

/**
 * Remove an operator from a location the caller owns (QM-67). They are signed out everywhere and
 * lose access to the location at once, including a queue stream they already have open.
 */
export const DELETE = defineRoute({ ...operatorsRoute, params: ["id", "userId"], handler: removeFromLocation });

async function removeFromLocation({
  user,
  params: { id, userId },
}: RouteInput<unknown, ServiceLocation, "id" | "userId">) {
  const prisma = getPrisma();
  const removed = await removeOperator(prisma, { actorId: user.sub, locationId: id, userId });
  if (!removed) {
    return apiError(404, "OPERATOR_NOT_FOUND", "This person is not an operator at this location");
  }
  publishStaffAccessRevoked(id, userId);

  return NextResponse.json({ removed: true }, { status: 200 });
}
