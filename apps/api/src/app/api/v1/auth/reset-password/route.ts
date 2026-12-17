import { NextResponse } from "next/server";
import { type ResetPasswordRequest, ResetPasswordRequestSchema } from "@qm/shared";
import { hashPassword, hashToken } from "@/lib/auth/password";
import { setKnownPassword } from "@/lib/auth/accountPassword";
import { lockUserRow } from "@/lib/account/lockUser";
import { PASSWORD_BREACHED_MESSAGE, isBreachedPassword } from "@/lib/auth/breachedPassword";
import { apiError } from "@/lib/http";
import { getPrisma } from "@/lib/prisma";
import { defineRoute, type PublicRouteInput } from "@/lib/route/pipeline";

export const POST = defineRoute({
  roles: "public",
  rateLimit: { by: "ip", prefix: "auth:reset", limit: 10, windowMs: 60_000, message: "Too many reset attempts" },
  body: ResetPasswordRequestSchema,
  handler: resetPassword,
});

async function resetPassword({ body }: PublicRouteInput<ResetPasswordRequest>) {
  const prisma = getPrisma();
  const tokenHash = hashToken(body.token);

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
  if (await isBreachedPassword(body.newPassword)) {
    return apiError(400, "PASSWORD_BREACHED", PASSWORD_BREACHED_MESSAGE);
  }

  const newHash = await hashPassword(body.newPassword);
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
