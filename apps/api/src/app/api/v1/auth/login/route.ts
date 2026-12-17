import { NextResponse } from "next/server";
import { type LoginRequest, LoginRequestSchema } from "@qm/shared";
import { verifyPassword } from "@/lib/auth/password";
import { findOwnPendingSignup, MAX_LIVE_SIGNUPS_PER_ADDRESS, padPasswordChecks } from "@/lib/auth/pendingSignup";

/**
 * Password checks every login does once past the rate limits, whatever the address (QM-112): an
 * address with no account checks its waiting sign-ups (always this many, padded), so one with an
 * account pads its own check to the same number, and timing doesn't show whether it exists.
 */
export const LOGIN_PASSWORD_CHECKS = MAX_LIVE_SIGNUPS_PER_ADDRESS;
import { issueAuthSession } from "@/lib/auth/session";
import { apiError } from "@/lib/http";
import { isUnacceptedInvite } from "@/lib/operators/operators";
import { getPrisma } from "@/lib/prisma";
import { checkRateLimit, refundRateLimit } from "@/lib/rate-limit";
import { defineRoute, type PublicRouteInput } from "@/lib/route/pipeline";

export const POST = defineRoute({
  roles: "public",
  rateLimit: { by: "ip", prefix: "auth:login", limit: 20, windowMs: 60_000, message: "Too many login attempts" },
  body: LoginRequestSchema,
  handler: logIn,
});

async function logIn({ body, ip }: PublicRouteInput<LoginRequest>) {
  const { email, password } = body;
  // Per-account limits (QM-34). The strict cap is per (account, client IP): it stops brute
  // force without letting an attacker lock the owner out. The account-wide backstop slows
  // guessing spread across many IPs. A slot is reserved up front (atomically, so concurrent
  // bursts can't all slip under the cap during the slow password check) and refunded on a
  // successful login, so only failures count. Unknown emails get the same 429 (no discovery).
  const failKeys = [
    { key: `auth:login:fail:${email}:${ip}`, limit: 10, windowMs: 15 * 60_000 },
    { key: `auth:login:fail:${email}`, limit: 100, windowMs: 60 * 60_000 },
  ];
  const reserved: string[] = [];
  for (const { key, limit, windowMs } of failKeys) {
    if (!checkRateLimit(key, limit, windowMs).allowed) {
      reserved.forEach(refundRateLimit);
      return apiError(429, "RATE_LIMITED", "Too many failed login attempts. Try again later.");
    }
    reserved.push(key);
  }

  const prisma = getPrisma();

  const user = await prisma.user.findUnique({
    where: { email },
    include: { serviceProfile: true },
  });

  // QM-112: no account whose holder knows a password (none, deleted, or an invite nobody
  // accepted). A sign-up made with this email and password that is waiting for its confirmation
  // link gets its own answer, so the app can say "check your email" and offer a new link. Only
  // someone who knows the password learns that such a sign-up exists.
  if (!user || user.deletedAt || isUnacceptedInvite(user)) {
    if (await findOwnPendingSignup(prisma, email, password)) {
      reserved.forEach(refundRateLimit);
      return apiError(403, "EMAIL_NOT_VERIFIED", "Confirm your email address first: use the link we emailed you");
    }
    return apiError(401, "INVALID_CREDENTIALS", "Invalid email or password");
  }

  const valid = await verifyPassword(password, user.passwordHash);
  await padPasswordChecks(password, LOGIN_PASSWORD_CHECKS - 1);
  if (!valid) {
    return apiError(401, "INVALID_CREDENTIALS", "Invalid email or password");
  }

  // Successful login: give back the reserved slots so only failures count.
  reserved.forEach(refundRateLimit);

  const session = await issueAuthSession(prisma, {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    organizationId: user.serviceProfile?.organizationId ?? null,
  });

  return NextResponse.json(session, { status: 200 });
}
