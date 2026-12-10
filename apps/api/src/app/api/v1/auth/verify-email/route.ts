import { NextResponse } from "next/server";
import { VerifyEmailRequestSchema, type VerifyEmailErrorCode } from "@qm/shared";
import { confirmPendingSignup } from "@/lib/auth/pendingSignup";
import { notifyFounderOfNewClinicAfterResponse } from "@/lib/email/founderReview";
import { apiError, parseJsonBody } from "@/lib/http";
import { sweepLapsedInvitesAfterResponse } from "@/lib/operators/operators";
import { getPrisma } from "@/lib/prisma";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

/** What each refusal says; the web app's confirmation screen words its own next step. */
const REFUSALS: Record<VerifyEmailErrorCode, { status: number; message: string }> = {
  VERIFICATION_LINK_INVALID: { status: 400, message: "This confirmation link doesn't work" },
  VERIFICATION_LINK_EXPIRED: { status: 400, message: "This confirmation link has expired" },
  VERIFICATION_LINK_USED: { status: 400, message: "This confirmation link has already been used" },
  VERIFICATION_PASSWORD_MISMATCH: { status: 400, message: "That isn't the password chosen when signing up" },
  EMAIL_EXISTS: { status: 409, message: "An account with this email already exists" },
};

/**
 * QM-112: the sign-up confirmation link, with the password chosen at sign-up. Creates the account,
 * its address confirmed; the person then signs in. The link alone creates nothing: someone who
 * signed up with another person's address can't get an account from that person's click. No
 * session is issued here.
 */
export async function POST(request: Request) {
  const ip = getClientIp(request);
  if (!checkRateLimit(`auth:verify-email:${ip}`, 10, 60_000).allowed) {
    return apiError(429, "RATE_LIMITED", "Too many attempts");
  }

  const body = await parseJsonBody(request, VerifyEmailRequestSchema);
  if (!body.ok) return body.response;

  const prisma = getPrisma();
  sweepLapsedInvitesAfterResponse(prisma);

  const result = await confirmPendingSignup(prisma, body.data.token, body.data.password);
  if (!result.ok) {
    // Wrong passwords for one sign-up's link, past the cap (`CONFIRM_FAILURES_PER_SIGNUP`).
    if (result.code === "RATE_LIMITED") {
      return apiError(429, "RATE_LIMITED", "Too many attempts. Wait 15 minutes, then try again.");
    }
    const { status, message } = REFUSALS[result.code];
    return apiError(status, result.code, message);
  }
  // QM-81: the account and its clinic are committed; the founder is told a clinic is waiting
  // for review once the response has gone out (not awaited).
  if (result.organizationId) notifyFounderOfNewClinicAfterResponse(prisma, result.organizationId);
  return NextResponse.json({ email: result.email, message: "Email confirmed. You can sign in now." }, { status: 200 });
}
