import { NextResponse } from "next/server";
import type { TicketAlertsResponse } from "@qm/shared";
import { turnOffWalkInAlerts } from "@/lib/notifications/walkInPhoneCode";
import { getPrisma } from "@/lib/prisma";
import { publishQueueUpdate } from "@/lib/queue/events";
import { walkInAccess } from "@/lib/queue/walkInCodeRoute";
import { defineRoute, type RouteInput } from "@/lib/route/pipeline";

/**
 * `POST /queue/{id}/alerts/off` (QM-227): staff at the walk-in's location turn its alerts off when
 * the visitor asks, since a walk-in has no ticket of their own to do it on (QM-75's switch). Off
 * only: it takes no body. It never refuses a ticket the caller may act on, whatever its status and
 * whether or not SMS is configured: withdrawing consent is as easy as giving it (DPDP).
 */
export const POST = defineRoute({
  roles: ["OPERATOR", "SERVICE_PROVIDER"],
  rateLimit: {
    by: "user+ip",
    prefix: "queue-alerts-off",
    limit: 30,
    windowMs: 60_000,
    message: "Too many alert changes. Try again in a minute.",
  },
  params: ["id"],
  access: walkInAccess,
  handler: turnAlertsOff,
});

async function turnAlertsOff({ user, resource: entry }: RouteInput<unknown, { id: string; locationId: string }, "id">) {
  // The clinic's other desks re-read the queue and stop showing alerts on, or asking for a code.
  if (await turnOffWalkInAlerts(getPrisma(), entry, user.sub)) publishQueueUpdate(entry.locationId, "status");
  const answer: TicketAlertsResponse = { entry: { id: entry.id, smsConsent: false } };
  return NextResponse.json(answer, { status: 200 });
}
