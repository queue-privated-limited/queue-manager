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

/** A set-password link that still works: unused and unexpired (QM-104 lapsed invites, QM-219). */
export function usableLinkWhere(now: Date) {
  return { usedAt: null, expiresAt: { gt: now } } satisfies Prisma.PasswordResetTokenWhereInput;
}

/**
 * The set-password link with this hash, if it can still be spent: usable, and its account still
 * there and not deleted. One `where`, so each read checks the link and its account in a single
 * statement: reading the link and then its account (`include`) is two statements, and an account
 * deleted between them (QM-219: a confirmed sign-up cancelling the invite, or account deletion)
 * left a link with no account. A single statement only answers for its own moment: what makes
 * spending safe is that `POST /auth/reset-password` claims the link with this `where` again while
 * it holds the account's row lock (`lockUserRow`). Its `userId` can only name the account the link
 * was issued for: a deleted account's links go with it (onDelete: Cascade), so an account made
 * later at the same address never inherits one.
 */
export function spendableLinkWhere(tokenHash: string, now: Date) {
  return { tokenHash, ...usableLinkWhere(now), user: { deletedAt: null } } satisfies Prisma.PasswordResetTokenWhereInput;
}

/** Makes every unused set-password link for `userId` stop working. */
export async function retirePasswordTokens(db: TokenStore, userId: string, now: Date = new Date()): Promise<void> {
  await db.passwordResetToken.updateMany({ where: { userId, usedAt: null }, data: { usedAt: now } });
}

/** Makes one link stop working, given the raw token it carries. */
export async function retirePasswordToken(db: TokenStore, rawToken: string, now: Date = new Date()): Promise<void> {
  await db.passwordResetToken.updateMany({ where: { tokenHash: hashToken(rawToken), usedAt: null }, data: { usedAt: now } });
}
