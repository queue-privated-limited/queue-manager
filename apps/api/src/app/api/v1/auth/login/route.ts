import { NextResponse } from "next/server";
import { LoginRequestSchema } from "@qm/shared";
import { verifyPassword } from "@/lib/auth/password";
import { issueAuthSession } from "@/lib/auth/session";
import { apiError, parseJsonBody } from "@/lib/http";
import { getPrisma } from "@/lib/prisma";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

export async function POST(request: Request) {
  const ip = getClientIp(request);
  const rl = checkRateLimit(`auth:login:${ip}`, 20, 60_000);
  if (!rl.allowed) {
    return apiError(429, "RATE_LIMITED", "Too many login attempts");
  }

  const body = await parseJsonBody(request, LoginRequestSchema);
  if (!body.ok) return body.response;

  const { email, password } = body.data;
  // Per-account cap (QM-34): brute force against one account is limited however many IPs are used.
  const accountLimit = checkRateLimit(`auth:login:account:${email}`, 10, 15 * 60_000);
  if (!accountLimit.allowed) {
    return apiError(429, "RATE_LIMITED", "Too many login attempts for this account. Try again later.");
  }

  const prisma = getPrisma();

  const user = await prisma.user.findUnique({
    where: { email },
    include: { serviceProfile: true },
  });

  if (!user || user.deletedAt) {
    return apiError(401, "INVALID_CREDENTIALS", "Invalid email or password");
  }

  const valid = await verifyPassword(password, user.passwordHash);
  if (!valid) {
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
