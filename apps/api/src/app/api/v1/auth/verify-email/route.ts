import { NextResponse } from "next/server";
import { VerifyEmailRequestSchema, type VerifyEmailErrorCode } from "@qm/shared";
import { confirmPendingSignup } from "@/lib/auth/pendingSignup";
import { apiError, parseJsonBody } from "@/lib/http";
import { sweepLapsedInvitesAfterResponse } from "@/lib/operators/operators";
import { getPrisma } from "@/lib/prisma";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

/** What each refusal says; the web app's confirmation screen words its own next step. */
const REFUSALS: Record<VerifyEmailErrorCode, { status: number; message: string }> = {
  VERIFICATION_LINK_INVALID: { status: 400, message: "This confirmation link doesn't work" },
  VERIFICATION_LINK_EXPIRED: { status: 400, message: "This confirmation link has expired" },
  VERIFICATION_LINK_USED: { status: 400, message: "This confirmation link has already been used" },
  EMAIL_EXISTS: { status: 409, message: "An account with this email already exists" },
};

/**
 * QM-112: the sign-up confirmation link. Creates the account, its address confirmed; the person
 * then signs in. No session is issued here: the link may be opened on another device, or by
 * someone the sign-up's maker forwarded it to.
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

  const result = await confirmPendingSignup(prisma, body.data.token);
  if (!result.ok) {
    const { status, message } = REFUSALS[result.code];
    return apiError(status, result.code, message);
  }
  return NextResponse.json({ email: result.email, message: "Email confirmed. You can sign in now." }, { status: 200 });
}
