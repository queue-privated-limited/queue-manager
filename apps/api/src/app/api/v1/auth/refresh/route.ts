import { NextResponse } from "next/server";
import { type RefreshRequest, RefreshRequestSchema } from "@qm/shared";
import { hashToken } from "@/lib/auth/password";
import { issueAuthSession } from "@/lib/auth/session";
import { apiError } from "@/lib/http";
import { getPrisma } from "@/lib/prisma";
import { defineRoute, type PublicRouteInput } from "@/lib/route/pipeline";

export const POST = defineRoute({
  roles: "public",
  rateLimit: { by: "ip", prefix: "auth:refresh", limit: 30, windowMs: 60_000, message: "Too many refresh attempts" },
  body: RefreshRequestSchema,
  handler: refreshSession,
});

async function refreshSession({ body }: PublicRouteInput<RefreshRequest>) {
  const prisma = getPrisma();
  const tokenHash = hashToken(body.refreshToken);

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
