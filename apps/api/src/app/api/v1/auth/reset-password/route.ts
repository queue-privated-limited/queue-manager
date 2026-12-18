import { NextResponse } from "next/server";
import { type ResetPasswordRequest, ResetPasswordRequestSchema } from "@qm/shared";
import { hashPassword, hashToken } from "@/lib/auth/password";
import { setKnownPassword } from "@/lib/auth/accountPassword";
import { spendableLinkWhere } from "@/lib/auth/passwordToken";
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

/**
 * One refusal for every link that can't be spent: unknown, used, expired, or its account deleted
 * or replaced meanwhile (QM-219), so the answer doesn't say which.
 */
const invalidLink = () => apiError(400, "INVALID_RESET_TOKEN", "Password reset token is invalid or expired");

async function resetPassword({ body }: PublicRouteInput<ResetPasswordRequest>) {
  const prisma = getPrisma();
  const tokenHash = hashToken(body.token);

  // A first look, so a request without a spendable link never reaches the breach service or the
  // password hash. The claim in the transaction below decides.
  const link = await prisma.passwordResetToken.findFirst({
    where: spendableLinkWhere(tokenHash, new Date()),
    select: { id: true, userId: true },
  });
  if (!link) return invalidLink();

  // QM-100: after the token check, so a request without a valid link never reaches the service.
  if (await isBreachedPassword(body.newPassword)) {
    return apiError(400, "PASSWORD_BREACHED", PASSWORD_BREACHED_MESSAGE);
  }

  const newHash = await hashPassword(body.newPassword);
  const now = new Date();

  const updated = await prisma.$transaction(async (tx) => {
    // Same lock order as an operator invite (QM-67): the account row, then its tokens.
    await lockUserRow(tx, link.userId);
    // QM-219: claimed only if the link is still spendable once the account is locked. Deleting the
    // account (account deletion, or a confirmed sign-up cancelling the invite) takes this lock
    // first, so either it was deleted before (its links went with it and nothing is claimed) or it
    // can't be until this commits. Two requests for one link take turns here too; the second
    // claims nothing.
    const claimed = await tx.passwordResetToken.updateMany({
      where: { id: link.id, ...spendableLinkWhere(tokenHash, now) },
      data: { usedAt: now },
    });
    if (claimed.count === 0) return false;
    // QM-56: every other outstanding link for this account is retired too, so a second email
    // can't be used. QM-67: an invited operator has now chosen a password, so the invite is no
    // longer pending.
    await setKnownPassword(tx, link.userId, newHash, now);
    // QM-112: the link was emailed to the address, so using it proves the holder owns it. This is
    // how an invited operator's address is confirmed when they accept the invite.
    await tx.user.updateMany({ where: { id: link.userId, emailVerifiedAt: null }, data: { emailVerifiedAt: now } });
    await tx.refreshToken.updateMany({
      where: { userId: link.userId, revokedAt: null },
      data: { revokedAt: now },
    });
    return true;
  });

  if (!updated) return invalidLink();

  return NextResponse.json(
    { message: "Password updated successfully" },
    { status: 200 },
  );
}
