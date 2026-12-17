import * as Sentry from "@sentry/nextjs";
import { after, NextResponse } from "next/server";
import { type ResendVerificationRequest, ResendVerificationRequestSchema } from "@qm/shared";
import {
  findOwnPendingSignup,
  renewPendingSignupLink,
  reserveResend,
  sendSignupConfirmation,
} from "@/lib/auth/pendingSignup";
import { isUnacceptedInvite } from "@/lib/operators/operators";
import { getPrisma } from "@/lib/prisma";
import { checkRateLimit, refundRateLimit } from "@/lib/rate-limit";
import { defineRoute, type PublicRouteInput } from "@/lib/route/pipeline";

/**
 * Wrong passwords one network's resends for one address take in 15 minutes before they stop
 * checking. Per (address, IP), so a stranger's guesses from their network can't silence the owner's
 * resend from theirs.
 *
 * There is deliberately no per-address cap on failures (security review): it would let anyone
 * stop the owner's resends with wrong guesses, and resend is no password oracle to protect. The
 * answer and the work before it are the same whether or not a password matched, and a match only
 * emails the address's own inbox. Guessing stays bounded by this cap and the per-IP limit.
 */
export const RESEND_FAILURES_PER_ADDRESS_IP = 10;

/**
 * QM-112: a new confirmation link for a sign-up still waiting for one (the "check your email"
 * screen's resend). Email and password pick out the caller's own sign-up, so nobody can send links
 * for someone else's. The answer is the same whatever happened: whether a sign-up matched, an
 * account exists, or the sign-up's own resend budget (3 an hour) is spent. Only someone with the
 * sign-up's password can spend that budget, so strangers can't use it up.
 */
export const POST = defineRoute({
  roles: "public",
  rateLimit: { by: "ip", prefix: "auth:resend-verification", limit: 10, windowMs: 60_000, message: "Too many requests" },
  body: ResendVerificationRequestSchema,
  handler: resendVerification,
});

async function resendVerification({ body, ip }: PublicRouteInput<ResendVerificationRequest>) {
  const { email, password } = body;

  const prisma = getPrisma();
  const now = new Date();
  // Only failures count: a slot is reserved before the check (so a burst can't all slip under it)
  // and given back on a match. Past the cap no sign-up is checked, but the same work is done and
  // the answer is the same, so neither the cap nor the guess shows.
  const failKey = `auth:resend-verification:fail:${email}:${ip}`;
  const checking = checkRateLimit(failKey, RESEND_FAILURES_PER_ADDRESS_IP, 15 * 60_000).allowed;
  // The same lookup and password checks either way; past the cap the result is just not used.
  const found = await findOwnPendingSignup(prisma, email, password, now);
  const signup = checking ? found : null;
  if (signup) {
    refundRateLimit(failKey);
    // Everything a match does beyond the checks happens after the response, so the answer takes
    // as long whether or not the password matched.
    after(async () => {
      try {
        // Once the address has a real account, its waiting sign-ups can only answer EMAIL_EXISTS.
        const account = await prisma.user.findUnique({
          where: { email },
          select: { id: true, role: true, deletedAt: true, pendingInviteAt: true },
        });
        const free = !account || isUnacceptedInvite(account);
        if (free && reserveResend(signup.id)) {
          const rawToken = await renewPendingSignupLink(prisma, signup.id, now);
          // Awaited, so `after()` keeps the instance alive until the email is handed over.
          if (rawToken) await sendSignupConfirmation(email, rawToken, "[resend-verification]");
        }
      } catch (err) {
        Sentry.captureException(err);
      }
    });
  }

  return NextResponse.json(
    { message: "If that sign-up is waiting for confirmation, we've sent a new link to the address." },
    { status: 200 },
  );
}
