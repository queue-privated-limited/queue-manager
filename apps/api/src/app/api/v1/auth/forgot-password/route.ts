import { NextResponse } from "next/server";
import { ForgotPasswordRequestSchema } from "@qm/shared";
import { generateOpaqueToken, hashToken } from "@/lib/auth/password";
import { apiError, parseJsonBody } from "@/lib/http";
import { getPrisma } from "@/lib/prisma";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

const RESET_TTL_MS = 15 * 60 * 1000; // 15 minutes

export async function POST(request: Request) {
  const ip = getClientIp(request);
  const rl = checkRateLimit(`auth:forgot:${ip}`, 10, 60_000);
  if (!rl.allowed) {
    return apiError(429, "RATE_LIMITED", "Too many password reset requests");
  }

  const body = await parseJsonBody(request, ForgotPasswordRequestSchema);
  if (!body.ok) return body.response;

  // Per-account cap (QM-34): stops reset-email/SMS pumping at one address from many IPs.
  // Over the cap we silently skip sending and still return the generic 200, so an attacker
  // can't block the owner's recovery or learn that a limit was hit; earlier links stay valid.
  const withinAccountCap = checkRateLimit(`auth:forgot:account:${body.data.email}`, 5, 60 * 60_000).allowed;

  const prisma = getPrisma();
  const user = withinAccountCap
    ? await prisma.user.findUnique({ where: { email: body.data.email } })
    : null;

  if (user && !user.deletedAt) {
    const rawToken = generateOpaqueToken(32);
    await prisma.passwordResetToken.create({
      data: {
        userId: user.id,
        tokenHash: hashToken(rawToken),
        expiresAt: new Date(Date.now() + RESET_TTL_MS),
      },
    });
    // Email/SMS delivery adapter is wired in QM-15; never return rawToken in HTTP response
  }

  // Always return 200 to prevent account enumeration
  return NextResponse.json(
    {
      message:
        "If an account exists for that email, a password reset link has been sent.",
    },
    { status: 200 },
  );
}
