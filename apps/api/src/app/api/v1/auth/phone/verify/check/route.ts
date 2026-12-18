import { after, NextResponse } from "next/server";
import { type PhoneVerifyCheckRequest, PhoneVerifyCheckRequestSchema } from "@qm/shared";
import { PROFILE_SELECT, toProfile } from "@/lib/auth/profile";
import { apiError } from "@/lib/http";
import { sweepSendLedgersAfterResponse } from "@/lib/notifications/after-response";
import { checkPhoneVerification, PHONE_CHECK_MIN_RESPONSE_MS } from "@/lib/notifications/phoneVerifyCaps";
import { selectPhoneVerifyProvider } from "@/lib/notifications/verifyProvider";
import { getPrisma } from "@/lib/prisma";
import { holdResponseUntil } from "@/lib/responseFloor";
import { defineRoute, type RouteInput } from "@/lib/route/pipeline";

/**
 * `POST /auth/phone/verify/check` (QM-214, ADR-008 decision 3): takes only the code. The phone comes
 * from the account's newest pending row, never from the request, and is written to the account as
 * verified only if that row is still the newest and open when Verify approves.
 *
 * Every 200 and 400 is held to `PHONE_CHECK_MIN_RESPONSE_MS` (1.5 s) from the request, waited out
 * after every transaction has committed, so a row that never reached Verify (suppressed by a shared
 * cap) answers no faster than one Verify had to check. A Verify answer slower than the floor still
 * differs (accepted residual risk 8, bounded by 10 checks an hour per account).
 *
 * The verification proves possession of the phone, for text alerts only. It is never a sign-in,
 * reset or recovery factor (ADR-008 decision 9).
 */
export const POST = defineRoute({
  roles: ["USER"],
  // An early per-IP filter only; the durable 10 checks an hour per account are in the handler.
  rateLimit: {
    by: "ip",
    prefix: "auth:phone-verify:check",
    limit: 20,
    windowMs: 60_000,
    message: "Too many code checks. Try again in a minute.",
  },
  body: PhoneVerifyCheckRequestSchema,
  handler: checkPhoneCode,
});

const UNAVAILABLE_MESSAGE = "Phone verification isn't available right now. Try again later.";

async function checkPhoneCode({ user, body }: RouteInput<PhoneVerifyCheckRequest>) {
  const startedAt = Date.now();
  const choice = selectPhoneVerifyProvider();
  if (!choice.ok) return apiError(503, "PHONE_VERIFICATION_UNAVAILABLE", UNAVAILABLE_MESSAGE);

  const prisma = getPrisma();
  const outcome = await checkPhoneVerification(prisma, user.sub, body.code, choice.provider);
  after(() => sweepSendLedgersAfterResponse(prisma));

  switch (outcome.kind) {
    case "NO_ACCOUNT":
      return apiError(401, "UNAUTHORIZED", "User account not found");
    case "RATE_LIMITED":
      return apiError(429, "RATE_LIMITED", "Too many tries. Wait, then try again.", {
        retryAfterSeconds: outcome.retryAfterSeconds,
      });
    case "UNAVAILABLE":
      return apiError(503, "PHONE_VERIFICATION_UNAVAILABLE", UNAVAILABLE_MESSAGE);
    case "INCORRECT":
      await holdResponseUntil(startedAt + PHONE_CHECK_MIN_RESPONSE_MS);
      return apiError(400, "PHONE_CODE_INCORRECT", "That code isn't right. Check it and try again.");
    case "EXPIRED":
      await holdResponseUntil(startedAt + PHONE_CHECK_MIN_RESPONSE_MS);
      return apiError(400, "PHONE_CODE_EXPIRED", "That code has expired or can't be used any more. Ask for a new code.");
    case "VERIFIED": {
      const profile = await prisma.user.findUnique({ where: { id: user.sub }, select: PROFILE_SELECT });
      await holdResponseUntil(startedAt + PHONE_CHECK_MIN_RESPONSE_MS);
      if (!profile || profile.deletedAt) return apiError(401, "UNAUTHORIZED", "User account not found");
      return NextResponse.json({ user: toProfile(profile) }, { status: 200 });
    }
  }
}
