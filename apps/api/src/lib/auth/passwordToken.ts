import type { Prisma } from "../../../generated/prisma/client";
import { generateOpaqueToken, hashToken } from "./password";

type TokenStore = Pick<Prisma.TransactionClient, "passwordResetToken">;

/**
 * Creates a one-time set-password token for `userId` and returns the raw value, which goes into
 * an emailed link and nowhere else: only its hash is stored. `POST /auth/reset-password` spends
 * it. Used by forgot-password (QM-56) and operator invites (QM-67).
 */
export async function issuePasswordToken(
  db: TokenStore,
  userId: string,
  ttlMs: number,
  now: Date = new Date(),
): Promise<string> {
  const rawToken = generateOpaqueToken(32);
  await db.passwordResetToken.create({
    data: { userId, tokenHash: hashToken(rawToken), expiresAt: new Date(now.getTime() + ttlMs) },
  });
  return rawToken;
}

/** Makes every unused set-password link for `userId` stop working. */
export async function retirePasswordTokens(db: TokenStore, userId: string, now: Date = new Date()): Promise<void> {
  await db.passwordResetToken.updateMany({ where: { userId, usedAt: null }, data: { usedAt: now } });
}

/** Makes one link stop working, given the raw token it carries. */
export async function retirePasswordToken(db: TokenStore, rawToken: string, now: Date = new Date()): Promise<void> {
  await db.passwordResetToken.updateMany({ where: { tokenHash: hashToken(rawToken), usedAt: null }, data: { usedAt: now } });
}
