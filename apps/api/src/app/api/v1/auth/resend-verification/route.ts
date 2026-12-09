import { NextResponse } from "next/server";
import { ResendVerificationRequestSchema } from "@qm/shared";
import {
  findOwnPendingSignup,
  MAX_LIVE_SIGNUPS_PER_ADDRESS,
  padPasswordChecks,
  renewPendingSignupLink,
  reserveResend,
  sendSignupConfirmation,
} from "@/lib/auth/pendingSignup";
import { apiError, parseJsonBody } from "@/lib/http";
import { isUnacceptedInvite } from "@/lib/operators/operators";
import { getPrisma } from "@/lib/prisma";
import { checkRateLimit, getClientIp, refundRateLimit } from "@/lib/rate-limit";

/**
 * Wrong passwords one network's resends for one address take in 15 minutes before they stop
 * checking. Per (address, IP), so a stranger's guesses from their network can't silence the owner's
 * resend from theirs; the answer and the work are the same either way, so it isn't a password oracle.
 */
export const RESEND_FAILURES_PER_ADDRESS_IP = 10;

/**
 * QM-112: a new confirmation link for a sign-up still waiting for one (the "check your email"
 * screen's resend). Email and password pick out the caller's own sign-up, so nobody can send links
 * for someone else's. The answer is the same whatever happened: whether a sign-up matched, an
 * account exists, or the sign-up's own resend budget (3 an hour) is spent. Only someone with the
 * sign-up's password can spend that budget, so strangers can't use it up.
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
  // Only failures count: a slot is reserved before the check (so a burst can't all slip under it)
  // and given back on a match. Past the cap no sign-up is checked, but the same work is done and
  // the answer is the same, so neither the cap nor the guess shows.
  const failKey = `auth:resend-verification:fail:${email}:${ip}`;
  const checking = checkRateLimit(failKey, RESEND_FAILURES_PER_ADDRESS_IP, 15 * 60_000).allowed;
  const signup = checking
    ? await findOwnPendingSignup(prisma, email, password, now)
    : await padPasswordChecks(password, MAX_LIVE_SIGNUPS_PER_ADDRESS).then(() => null);
  if (signup) {
    refundRateLimit(failKey);
    // Once the address has a real account, its waiting sign-ups can only answer EMAIL_EXISTS.
    const account = await prisma.user.findUnique({
      where: { email },
      select: { id: true, role: true, deletedAt: true, pendingInviteAt: true },
    });
    const free = !account || isUnacceptedInvite(account);
    if (free && reserveResend(signup.id)) {
      const rawToken = await renewPendingSignupLink(prisma, signup.id, now);
      if (rawToken) sendSignupConfirmation(email, rawToken, "[resend-verification]");
    }
  }

  return NextResponse.json(
    { message: "If that sign-up is waiting for confirmation, we've sent a new link to the address." },
    { status: 200 },
  );
}
