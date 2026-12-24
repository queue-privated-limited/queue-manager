import type { NextResponse } from "next/server";
import type { AccessTokenPayload } from "@/lib/auth/jwt";
import { apiError, notFound } from "@/lib/http";
import { findWalkIn, type TicketRefusal } from "@/lib/notifications/walkInPhoneCode";
import { getPrisma } from "@/lib/prisma";
import { verifyLocationStaffAccess } from "@/lib/queue/access";

/**
 * What the walk-in desk routes share: who may act on which ticket (the two code routes, QM-215, and
 * turning alerts off, QM-227), and the code routes' refusals.
 */

/**
 * The walk-in, if the caller works at its location. A ticket elsewhere, an online ticket and an
 * unknown id all answer the same 404 (QM-130).
 */
export const walkInAccess = {
  notFound: "ENTRY_NOT_FOUND",
  load: async ({ user, params }: { user: AccessTokenPayload; params: { id: string } }) => {
    const prisma = getPrisma();
    const entry = await findWalkIn(prisma, params.id);
    if (!entry) return null;
    const access = await verifyLocationStaffAccess(prisma, user, entry.locationId);
    return access.ok ? entry : null;
  },
} as const;

export const UNAVAILABLE_MESSAGE = "Codes can't be sent or checked right now. Try again later.";

const REFUSAL_MESSAGES: Record<Exclude<TicketRefusal, "ENTRY_NOT_FOUND">, string> = {
  ENTRY_NOT_ACTIVE: "This ticket is no longer waiting, so it needs no code.",
  PHONE_ALREADY_CONFIRMED: "This ticket's phone is already confirmed.",
  WALK_IN_ALERTS_OFF: "Turn alerts are off for this ticket, so it needs no code.",
  CLINIC_NOT_APPROVED: "Codes can be sent once your clinic is approved.",
};

export function ticketRefused(code: TicketRefusal): NextResponse {
  return code === "ENTRY_NOT_FOUND" ? notFound(code) : apiError(409, code, REFUSAL_MESSAGES[code]);
}
