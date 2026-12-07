import { NextResponse } from "next/server";
import { ResetPasswordRequestSchema } from "@qm/shared";
import { hashPassword, hashToken } from "@/lib/auth/password";
import { retirePasswordTokens } from "@/lib/auth/passwordToken";
import { lockUserRow } from "@/lib/account/lockUser";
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
    // Same lock order as an operator invite (QM-67): the account row, then its tokens.
    await lockUserRow(tx, resetRecord.userId);
    const claimed = await tx.passwordResetToken.updateMany({
      where: { id: resetRecord.id, usedAt: null },
      data: { usedAt: now },
    });
    if (claimed.count === 0) return false;
    // QM-56: retire every other outstanding link for this account, so a second email can't be used.
    await retirePasswordTokens(tx, resetRecord.userId, now);

    await tx.user.update({
      where: { id: resetRecord.userId },
      // QM-67: an invited operator has now chosen a password, so the invite is no longer pending.
      data: { passwordHash: newHash, pendingInviteAt: null },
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
