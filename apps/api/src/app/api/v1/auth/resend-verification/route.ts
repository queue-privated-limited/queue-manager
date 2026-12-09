import { NextResponse } from "next/server";
import { ResendVerificationRequestSchema } from "@qm/shared";
import {
  findOwnPendingSignup,
  renewPendingSignupLink,
  sendSignupConfirmation,
  signupEmailKey,
  SIGNUP_EMAILS_PER_ADDRESS_PER_HOUR,
} from "@/lib/auth/pendingSignup";
import { apiError, parseJsonBody } from "@/lib/http";
import { isUnacceptedInvite } from "@/lib/operators/operators";
import { getPrisma } from "@/lib/prisma";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

/**
 * QM-112: a new confirmation link for a sign-up still waiting for one (the "check your email"
 * screen's resend). Email and password pick out the caller's own sign-up, so nobody can send links
 * for someone else's. The answer is the same whatever happened: whether a sign-up matched, an
 * account exists, or the per-address cap (shared with sign-up) was reached.
 */
export async function POST(request: Request) {
  const ip = getClientIp(request);
  if (!checkRateLimit(`auth:resend-verification:${ip}`, 10, 60_000).allowed) {
    return apiError(429, "RATE_LIMITED", "Too many requests");
  }

  const body = await parseJsonBody(request, ResendVerificationRequestSchema);
  if (!body.ok) return body.response;
  const { email, password } = body.data;

  const prisma = getPrisma();
  const now = new Date();
  const signup = await findOwnPendingSignup(prisma, email, password, now);
  if (signup) {
    // Once the address has a real account, its waiting sign-ups can only answer EMAIL_EXISTS.
    const account = await prisma.user.findUnique({
      where: { email },
      select: { id: true, role: true, deletedAt: true, pendingInviteAt: true },
    });
    const free = !account || isUnacceptedInvite(account);
    if (free && checkRateLimit(signupEmailKey(email), SIGNUP_EMAILS_PER_ADDRESS_PER_HOUR, 60 * 60_000).allowed) {
      const rawToken = await renewPendingSignupLink(prisma, signup.id, now);
      if (rawToken) sendSignupConfirmation(email, rawToken, "[resend-verification]");
    }
  }

  return NextResponse.json(
    { message: "If that sign-up is waiting for confirmation, we've sent a new link to the address." },
    { status: 200 },
  );
}
