import { NextResponse } from "next/server";
import { ResetPasswordRequestSchema } from "@qm/shared";
import { hashPassword, hashToken } from "@/lib/auth/password";
import { apiError, parseJsonBody } from "@/lib/http";
import { getPrisma } from "@/lib/prisma";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

export async function POST(request: Request) {
  const ip = getClientIp(request);
  const rl = checkRateLimit(`auth:reset:${ip}`, 10, 60_000);
  if (!rl.allowed) {
    return apiError(429, "RATE_LIMITED", "Too many reset attempts");
  }

  const body = await parseJsonBody(request, ResetPasswordRequestSchema);
  if (!body.ok) return body.response;

  const prisma = getPrisma();
  const tokenHash = hashToken(body.data.token);

  const resetRecord = await prisma.passwordResetToken.findUnique({
    where: { tokenHash },
    include: { user: true },
  });

  if (
    !resetRecord ||
    resetRecord.usedAt !== null ||
    resetRecord.expiresAt <= new Date() ||
    resetRecord.user.deletedAt
  ) {
    return apiError(
      400,
      "INVALID_RESET_TOKEN",
      "Password reset token is invalid or expired",
    );
  }

  const newHash = await hashPassword(body.data.newPassword);
  const now = new Date();

  const updated = await prisma.$transaction(async (tx) => {
    const claimed = await tx.passwordResetToken.updateMany({
      where: { id: resetRecord.id, usedAt: null },
      data: { usedAt: now },
    });
    if (claimed.count === 0) return false;
    // QM-56: retire every other outstanding link for this account, so a second email can't be used.
    await tx.passwordResetToken.updateMany({
      where: { userId: resetRecord.userId, usedAt: null },
      data: { usedAt: now },
    });

    await tx.user.update({
      where: { id: resetRecord.userId },
      data: { passwordHash: newHash },
    });
    await tx.refreshToken.updateMany({
      where: { userId: resetRecord.userId, revokedAt: null },
      data: { revokedAt: now },
    });
    return true;
  });

  if (!updated) {
    return apiError(
      400,
      "INVALID_RESET_TOKEN",
      "Password reset token has already been used",
    );
  }

  return NextResponse.json(
    { message: "Password updated successfully" },
    { status: 200 },
  );
}
