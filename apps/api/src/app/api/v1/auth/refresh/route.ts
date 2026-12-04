import { NextResponse } from "next/server";
import { RefreshRequestSchema } from "@qm/shared";
import { hashToken } from "@/lib/auth/password";
import { issueAuthSession } from "@/lib/auth/session";
import { apiError, parseJsonBody } from "@/lib/http";
import { getPrisma } from "@/lib/prisma";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

export async function POST(request: Request) {
  const ip = getClientIp(request);
  const rl = checkRateLimit(`auth:refresh:${ip}`, 30, 60_000);
  if (!rl.allowed) {
    return apiError(429, "RATE_LIMITED", "Too many refresh attempts");
  }

  const body = await parseJsonBody(request, RefreshRequestSchema);
  if (!body.ok) return body.response;

  const prisma = getPrisma();
  const tokenHash = hashToken(body.data.refreshToken);

  const stored = await prisma.refreshToken.findUnique({
    where: { tokenHash },
    include: { user: { include: { serviceProfile: true } } },
  });

  if (!stored) {
    return apiError(401, "INVALID_REFRESH_TOKEN", "Invalid refresh token");
  }

  if (stored.expiresAt <= new Date() || stored.user.deletedAt) {
    return apiError(401, "REFRESH_TOKEN_EXPIRED", "Refresh token expired");
  }

  // Atomic check-and-revoke inside transaction to prevent TOCTOU replay
  const now = new Date();
  const rotated = await prisma.$transaction(async (tx) => {
    const claimed = await tx.refreshToken.updateMany({
      where: { id: stored.id, revokedAt: null },
      data: { revokedAt: now },
    });

    if (claimed.count === 0) {
      await tx.refreshToken.updateMany({
        where: { userId: stored.userId, revokedAt: null },
        data: { revokedAt: now },
      });
      return null;
    }

    return issueAuthSession(tx as unknown as typeof prisma, {
      id: stored.user.id,
      name: stored.user.name,
      email: stored.user.email,
      role: stored.user.role,
      organizationId: stored.user.serviceProfile?.organizationId ?? null,
    });
  });

  if (!rotated) {
    return apiError(
      401,
      "REFRESH_TOKEN_REUSED",
      "Refresh token reuse detected; all sessions revoked",
    );
  }

  return NextResponse.json(rotated, { status: 200 });
}
