import { after, NextResponse } from "next/server";
import { type PhoneVerifyCheckRequest, PhoneVerifyCheckRequestSchema, type WalkInPhoneCheckResponse } from "@qm/shared";
import { apiError } from "@/lib/http";
import { notifyWalkInConfirmedAfterResponse, sweepSendLedgersAfterResponse } from "@/lib/notifications/after-response";
import { PHONE_CHECK_MIN_RESPONSE_MS } from "@/lib/notifications/phoneVerifyCaps";
import { selectPhoneVerifyProvider } from "@/lib/notifications/verifyProvider";
import { checkWalkInCode } from "@/lib/notifications/walkInPhoneCode";
import { getPrisma } from "@/lib/prisma";
import { publishQueueUpdate } from "@/lib/queue/events";
import { ticketRefused, UNAVAILABLE_MESSAGE, walkInAccess } from "@/lib/queue/walkInCodeRoute";
import { holdResponseUntil } from "@/lib/responseFloor";
import { defineRoute, type RouteInput } from "@/lib/route/pipeline";

/**
 * `POST /queue/{id}/phone/verify/check` (QM-215, ADR-008): staff enter the code the visitor read out.
 * Success confirms this ticket's phone for its own alerts and nothing else. As for accounts, every
 * answer about a code is held to `PHONE_CHECK_MIN_RESPONSE_MS`, after the commit, so a code a shared
 * cap suppressed can't be told from a mistyped one.
 */
export const POST = defineRoute({
  roles: ["OPERATOR", "SERVICE_PROVIDER"],
  // An early filter only: a ticket's codes allow 5 checks each (`countCheck`).
  rateLimit: {
    by: "user+ip",
    prefix: "queue-phone-verify-check",
    limit: 30,
    windowMs: 60_000,
    message: "Too many code checks. Try again in a minute.",
  },
  params: ["id"],
  body: PhoneVerifyCheckRequestSchema,
  access: walkInAccess,
  handler: checkCode,
});

async function checkCode({
  user,
  body,
  resource: entry,
}: RouteInput<PhoneVerifyCheckRequest, { id: string; locationId: string }, "id">) {
  const startedAt = Date.now();
  const choice = selectPhoneVerifyProvider();
  if (!choice.ok) return apiError(503, "PHONE_VERIFICATION_UNAVAILABLE", UNAVAILABLE_MESSAGE);

  const prisma = getPrisma();
  const outcome = await checkWalkInCode(prisma, entry.id, user.sub, body.code, choice.provider);
  if (outcome.kind === "CONFIRMED") notifyWalkInConfirmedAfterResponse(prisma, entry.id);
  else after(() => sweepSendLedgersAfterResponse(prisma));

  switch (outcome.kind) {
    case "REFUSED":
      return ticketRefused(outcome.code);
    case "UNAVAILABLE":
      return apiError(503, "PHONE_VERIFICATION_UNAVAILABLE", UNAVAILABLE_MESSAGE);
    case "INCORRECT":
      await holdResponseUntil(startedAt + PHONE_CHECK_MIN_RESPONSE_MS);
      return apiError(400, "PHONE_CODE_INCORRECT", "That code isn't right. Check it and try again.");
    case "EXPIRED":
      await holdResponseUntil(startedAt + PHONE_CHECK_MIN_RESPONSE_MS);
      return apiError(400, "PHONE_CODE_EXPIRED", "That code has expired or can't be used any more. Send a new code.");
    case "CONFIRMED": {
      // The clinic's other desks re-read the queue and stop asking for this ticket's code.
      publishQueueUpdate(entry.locationId, "status");
      await holdResponseUntil(startedAt + PHONE_CHECK_MIN_RESPONSE_MS);
      const answer: WalkInPhoneCheckResponse = { entry: { id: entry.id, phoneConfirmed: true } };
      return NextResponse.json(answer, { status: 200 });
    }
  }
}
