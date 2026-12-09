import { NextResponse } from "next/server";
import { ResetPasswordRequestSchema } from "@qm/shared";
import { hashPassword, hashToken } from "@/lib/auth/password";
import { setKnownPassword } from "@/lib/auth/accountPassword";
import { lockUserRow } from "@/lib/account/lockUser";
import { PASSWORD_BREACHED_MESSAGE, isBreachedPassword } from "@/lib/auth/breachedPassword";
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

  // QM-100: after the token check, so a request without a valid link never reaches the service.
  if (await isBreachedPassword(body.data.newPassword)) {
    return apiError(400, "PASSWORD_BREACHED", PASSWORD_BREACHED_MESSAGE);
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
    // QM-56: every other outstanding link for this account is retired too, so a second email
    // can't be used. QM-67: an invited operator has now chosen a password, so the invite is no
    // longer pending.
    await setKnownPassword(tx, resetRecord.userId, newHash, now);
    // QM-112: the link was emailed to the address, so using it proves the holder owns it. This is
    // how an invited operator's address is confirmed when they accept the invite.
    await tx.user.updateMany({ where: { id: resetRecord.userId, emailVerifiedAt: null }, data: { emailVerifiedAt: now } });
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
