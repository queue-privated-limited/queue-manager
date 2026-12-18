import { NextResponse } from "next/server";
import { type TicketAlertsResponse, type UpdateTicketAlertsRequest, UpdateTicketAlertsRequestSchema } from "@qm/shared";
import { apiError } from "@/lib/http";
import { getPrisma } from "@/lib/prisma";
import { findOwnTicket, setTicketSmsConsent, type OwnTicket } from "@/lib/queue/ticketAlerts";
import { defineRoute, type RouteInput } from "@/lib/route/pipeline";

/** QM-75: the visitor turns SMS alerts on or off for one of their own active tickets. */
export const PATCH = defineRoute({
  roles: ["USER"],
  rateLimit: { by: "user", prefix: "queue-alerts", limit: 20, windowMs: 60_000, message: "Too many alert changes" },
  params: ["id"],
  body: UpdateTicketAlertsRequestSchema,
  access: {
    // QM-150: another visitor's ticket and a walk-in answer exactly like an unknown id.
    notFound: "ENTRY_NOT_FOUND",
    load: ({ user, params }) => findOwnTicket(getPrisma(), params.id, user.sub),
  },
  handler: updateTicketAlerts,
});

async function updateTicketAlerts({ user, body, resource }: RouteInput<UpdateTicketAlertsRequest, OwnTicket, "id">) {
  const result = await setTicketSmsConsent(getPrisma(), resource, user.sub, body.smsConsent);
  if (!result.ok) return apiError(result.status, result.code, result.message);
  const answer: TicketAlertsResponse = { entry: { id: resource.id, smsConsent: result.smsConsent } };
  return NextResponse.json(answer, { status: 200 });
}
