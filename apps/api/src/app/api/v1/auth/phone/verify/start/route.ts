import { after, NextResponse } from "next/server";
import * as Sentry from "@sentry/nextjs";
import { type PhoneVerifyStartRequest, PhoneVerifyStartRequestSchema, type PhoneVerifyStartResponse } from "@qm/shared";
import { apiError } from "@/lib/http";
import { sweepSendLedgersAfterResponse } from "@/lib/notifications/after-response";
import { thrownErrorFacts } from "@/lib/notifications/errorCodes";
import { reservePhoneVerification, sendReservedVerification } from "@/lib/notifications/phoneVerifyCaps";
import { selectPhoneVerifyProvider } from "@/lib/notifications/verifyProvider";
import { getPrisma } from "@/lib/prisma";
import { defineRoute, type RouteInput } from "@/lib/route/pipeline";

/**
 * `POST /auth/phone/verify/start` (QM-214, ADR-008 decision 3): sends a one-time code to an Indian
 * mobile, for the signed-in visitor's account.
 *
 * It answers `202 CODE_SENT_IF_ALLOWED` whether a code goes out or a shared cap (5 a day per phone
 * across accounts, 200 a day globally) suppressed it, and calls Verify only after the response, so
 * neither the body nor the timing tells a caller that another account is verifying the number or
 * that a budget is spent. Only the caller's own limits answer 429 (a 60 s cooldown, 3 an hour, 5 a
 * day), computed from the account's rows, so the 429 is the same for every phone. Accepted residual
 * risks (ADR-008): a stranger can spend a phone's 5 daily starts (1), and a start Verify refuses
 * after the response looks like a sent one (5).
 */
export const POST = defineRoute({
  roles: ["USER"],
  // An early per-IP filter only (QM-72's accepted risk on in-memory limits); the durable caps are
  // counted from the database in `reservePhoneVerification`.
  rateLimit: {
    by: "ip",
    prefix: "auth:phone-verify:start",
    limit: 10,
    windowMs: 60_000,
    message: "Too many verification requests. Try again in a minute.",
  },
  body: PhoneVerifyStartRequestSchema,
  handler: startPhoneVerification,
});

const ACCEPTED: PhoneVerifyStartResponse = { status: "CODE_SENT_IF_ALLOWED" };

async function startPhoneVerification({ user, body }: RouteInput<PhoneVerifyStartRequest>) {
  const choice = selectPhoneVerifyProvider();
  if (!choice.ok) {
    return apiError(503, "PHONE_VERIFICATION_UNAVAILABLE", "Phone verification isn't available right now. Try again later.");
  }

  const prisma = getPrisma();
  const outcome = await reservePhoneVerification(prisma, user.sub, body.phone);
  if (outcome.kind === "NO_ACCOUNT") return apiError(401, "UNAUTHORIZED", "User account not found");
  if (outcome.kind === "RATE_LIMITED") {
    return apiError(429, "RATE_LIMITED", "You've asked for a code recently. Wait, then try again.", {
      retryAfterSeconds: outcome.retryAfterSeconds,
    });
  }

  const verificationId = outcome.kind === "RESERVED" ? outcome.verificationId : null;
  after(async () => {
    if (verificationId) {
      try {
        await sendReservedVerification(prisma, verificationId, choice.provider);
      } catch (err) {
        // A database error: fixed facts only, never the error's text (QM-151).
        Sentry.captureMessage("Phone verification send not recorded", {
          level: "error",
          tags: { phone_verification_id: verificationId, error_name: thrownErrorFacts(err).errorName },
          fingerprint: ["phone-verify-send-not-recorded"],
        });
      }
    }
    await sweepSendLedgersAfterResponse(prisma);
  });
  return NextResponse.json(ACCEPTED, { status: 202 });
}
