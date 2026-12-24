import { after, NextResponse } from "next/server";
import type { PhoneVerifyStartResponse } from "@qm/shared";
import { apiError } from "@/lib/http";
import { sendVerificationAfterResponse } from "@/lib/notifications/after-response";
import { selectPhoneVerifyProvider } from "@/lib/notifications/verifyProvider";
import { reserveWalkInCode, type DeskLimit } from "@/lib/notifications/walkInPhoneCode";
import { getPrisma } from "@/lib/prisma";
import { ticketRefused, UNAVAILABLE_MESSAGE, walkInAccess } from "@/lib/queue/walkInCodeRoute";
import { defineRoute, type RouteInput } from "@/lib/route/pipeline";

/**
 * `POST /queue/{id}/phone/verify/start` (QM-215, ADR-008): staff at the walk-in's location text a
 * one-time code to the ticket's phone, for the visitor to read out. No body: the phone is the
 * ticket's. It answers `202 CODE_SENT_IF_ALLOWED` whether a code goes out or a cap shared with
 * accounts suppressed it, and calls Verify after the response, as `POST /auth/phone/verify/start`
 * does; only the desk's own limits (per ticket, per organization) answer 429.
 */
export const POST = defineRoute({
  roles: ["OPERATOR", "SERVICE_PROVIDER"],
  // An early filter only; the durable caps are counted from the database in `reserveWalkInCode`.
  rateLimit: {
    by: "user+ip",
    prefix: "queue-phone-verify-start",
    limit: 20,
    windowMs: 60_000,
    message: "Too many code requests. Try again in a minute.",
  },
  params: ["id"],
  access: walkInAccess,
  handler: startWalkInCode,
});

const ACCEPTED: PhoneVerifyStartResponse = { status: "CODE_SENT_IF_ALLOWED" };

const LIMIT_MESSAGES: Record<DeskLimit["limit"], string> = {
  COOLDOWN: "A code was sent less than a minute ago.",
  TICKET: "No more codes can be sent for this ticket. Enter the last one, or call them by token number.",
  ORGANIZATION: "Your clinic has reached today's limit for codes.",
};

async function startWalkInCode({ user, resource: entry }: RouteInput<unknown, { id: string }, "id">) {
  const choice = selectPhoneVerifyProvider();
  if (!choice.ok) return apiError(503, "PHONE_VERIFICATION_UNAVAILABLE", UNAVAILABLE_MESSAGE);

  const prisma = getPrisma();
  const outcome = await reserveWalkInCode(prisma, entry.id, user.sub);
  if (outcome.kind === "REFUSED") return ticketRefused(outcome.code);
  if (outcome.kind === "RATE_LIMITED") {
    const { kind: _kind, ...details } = outcome;
    return apiError(429, "RATE_LIMITED", LIMIT_MESSAGES[outcome.limit], details);
  }

  const verificationId = outcome.kind === "RESERVED" ? outcome.verificationId : null;
  after(() => sendVerificationAfterResponse(prisma, verificationId, choice.provider));
  return NextResponse.json(ACCEPTED, { status: 202 });
}
