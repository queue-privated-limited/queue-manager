import { NextResponse } from "next/server";
import { RegisterRequestSchema, type RegisterRequest, type RegisterResponse } from "@qm/shared";
import {
  createPendingSignup,
  sendSignupConfirmation,
  signupEmailKey,
  SIGNUP_EMAILS_PER_ADDRESS_PER_HOUR,
} from "@/lib/auth/pendingSignup";
import { hashPassword } from "@/lib/auth/password";
import { PASSWORD_BREACHED_MESSAGE, isBreachedPassword } from "@/lib/auth/breachedPassword";
import { apiError, parseJsonBody } from "@/lib/http";
import { isUnacceptedInvite, sweepLapsedInvitesAfterResponse } from "@/lib/operators/operators";
import { getPrisma } from "@/lib/prisma";
import { checkRateLimit, getClientIp, refundRateLimit } from "@/lib/rate-limit";

/**
 * QM-76: sign-up answers 409 for an email that already has an account, which tells the caller the
 * account exists. That answer stays (QM-112 kept it, so a person who has an account is told to
 * sign in instead of waiting for an email that never comes); instead one IP gets at most this many
 * of them an hour. Past the cap every sign-up from that IP gets 429, so the 429 says nothing about
 * the address tried. Sign-ups of new emails don't count.
 * The cap is generous because Indian mobile carriers put many phones behind one shared IP, and a
 * visitor who forgot their account should not lock out the others. It slows bulk probing; it can't
 * stop a prober who rotates IPs. Like every limit here it lives in memory, so a restart resets it.
 */
const EMAIL_EXISTS_ANSWERS_PER_HOUR = 20;

export async function POST(request: Request) {
  const ip = getClientIp(request);
  const rl = checkRateLimit(`auth:register:${ip}`, 10, 60_000);
  if (!rl.allowed) {
    return apiError(429, "RATE_LIMITED", "Too many registration attempts");
  }

  const body = await parseJsonBody(request, RegisterRequestSchema);
  if (!body.ok) return body.response;

  // QM-100: before the email lookup, so this answer says nothing about whether the email exists.
  if (await isBreachedPassword(body.data.password)) {
    return apiError(400, "PASSWORD_BREACHED", PASSWORD_BREACHED_MESSAGE);
  }

  // Reserve a slot before the lookup (atomically, so a concurrent burst can't all slip under the
  // cap) and give it back unless this request ends up answering "email exists".
  const existsKey = `auth:register:exists:${ip}`;
  if (!checkRateLimit(existsKey, EMAIL_EXISTS_ANSWERS_PER_HOUR, 60 * 60_000).allowed) {
    // Logged so the cap's effect on real visitors (shared carrier IPs) can be watched after release.
    console.warn("[register] email-exists cap reached for a client IP; answering 429");
    return apiError(429, "RATE_LIMITED", "Too many registration attempts");
  }
  let answeredEmailExists = false;
  try {
    const response = await register(body.data);
    answeredEmailExists = response.status === 409;
    return response;
  } finally {
    if (!answeredEmailExists) refundRateLimit(existsKey);
  }
}

/**
 * QM-112: sign-up creates no account. It stores the sign-up and emails a link that confirms the
 * address; following it (`POST /auth/verify-email`) creates the account, which can then sign in.
 */
async function register(data: RegisterRequest): Promise<Response> {
  const { email, password } = data;
  const prisma = getPrisma();

  sweepLapsedInvitesAfterResponse(prisma);

  // An address is taken only by an account whose holder knows its password. An operator invite
  // nobody accepted (live or lapsed, QM-104) doesn't take it: confirming this sign-up cancels the
  // invite. Another sign-up waiting for confirmation doesn't either: it isn't an account.
  const existing = await prisma.user.findUnique({
    where: { email },
    select: { id: true, role: true, deletedAt: true, pendingInviteAt: true },
  });
  if (existing && !isUnacceptedInvite(existing)) {
    return apiError(409, "EMAIL_EXISTS", "An account with this email already exists");
  }

  // Hashed whether or not the email goes out, so the answer takes about as long either way.
  const chosenPasswordHash = await hashPassword(password);
  // Past the per-address cap nothing is stored or sent and the answer is the same, so a stranger
  // can't flood an inbox with confirmation emails, nor learn that a cap was reached.
  if (checkRateLimit(signupEmailKey(email), SIGNUP_EMAILS_PER_ADDRESS_PER_HOUR, 60 * 60_000).allowed) {
    const rawToken = await createPendingSignup(prisma, { ...data, chosenPasswordHash });
    sendSignupConfirmation(email, rawToken, "[register]");
  }

  const response: RegisterResponse = {
    status: "VERIFICATION_SENT",
    email,
    message: "Check your email: we've sent a link to confirm the address. Your account is created when you use it.",
  };
  return NextResponse.json(response, { status: 202 });
}
