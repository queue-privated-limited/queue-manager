import { NextResponse } from "next/server";
import { LoginRequestSchema } from "@qm/shared";
import { verifyPassword } from "@/lib/auth/password";
import { issueAuthSession } from "@/lib/auth/session";
import { apiError, parseJsonBody } from "@/lib/http";
import { getPrisma } from "@/lib/prisma";
import { checkRateLimit, getClientIp, isRateLimited } from "@/lib/rate-limit";

export async function POST(request: Request) {
  const ip = getClientIp(request);
  const rl = checkRateLimit(`auth:login:${ip}`, 20, 60_000);
  if (!rl.allowed) {
    return apiError(429, "RATE_LIMITED", "Too many login attempts");
  }

  const body = await parseJsonBody(request, LoginRequestSchema);
  if (!body.ok) return body.response;

  const { email, password } = body.data;
  // Per-account limits (QM-34). Only failed attempts count, so a correct password never uses
  // the budget. The strict cap is per (account, client IP): it stops brute force without
  // letting an attacker lock the owner out. The account-wide backstop slows guessing spread
  // across many IPs. Both answer the same way for unknown emails (no account discovery).
  const failKeys = [
    { key: `auth:login:fail:${email}:${ip}`, limit: 10, windowMs: 15 * 60_000 },
    { key: `auth:login:fail:${email}`, limit: 100, windowMs: 60 * 60_000 },
  ];
  if (failKeys.some(({ key, limit }) => isRateLimited(key, limit))) {
    return apiError(429, "RATE_LIMITED", "Too many failed login attempts. Try again later.");
  }
  const recordFailure = () => {
    for (const { key, limit, windowMs } of failKeys) checkRateLimit(key, limit, windowMs);
  };

  const prisma = getPrisma();

  const user = await prisma.user.findUnique({
    where: { email },
    include: { serviceProfile: true },
  });

  if (!user || user.deletedAt) {
    recordFailure();
    return apiError(401, "INVALID_CREDENTIALS", "Invalid email or password");
  }

  const valid = await verifyPassword(password, user.passwordHash);
  if (!valid) {
    recordFailure();
    return apiError(401, "INVALID_CREDENTIALS", "Invalid email or password");
  }

  const session = await issueAuthSession(prisma, {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    organizationId: user.serviceProfile?.organizationId ?? null,
  });

  return NextResponse.json(session, { status: 200 });
}
