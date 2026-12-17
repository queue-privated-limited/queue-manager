import type { Prisma, PrismaClient } from "../../../generated/prisma/client";
import { unusablePasswordHash } from "./password";
import { retirePasswordTokens } from "./passwordToken";

/**
 * The one place the password column is written (QM-67). "This account has a password its holder
 * knows" and "an invite is still pending" must never disagree: a pending invite is what lets a
 * provider's removal delete an unused account, so a password written without clearing it would
 * put a real account at risk. A test fails if `passwordHash` is written anywhere else.
 */

/** Column values for an account whose holder chose, or was given, this password. */
export function knownPassword(passwordHash: string) {
  return { passwordHash, pendingInviteAt: null } satisfies Prisma.UserUpdateInput;
}

/**
 * Column values for an account created by an invite: a stored password no password matches
 * (`unusablePasswordHash`), so nobody can sign in until the invitee sets a password of their own.
 */
export function unknownPassword(now: Date) {
  return { passwordHash: unusablePasswordHash(), pendingInviteAt: now } satisfies Prisma.UserUpdateInput;
}

/**
 * Column values for an invited account that is invited again before setting a password: the
 * invite is still pending, and its 72 hours (QM-104) count from now.
 */
export function renewedInvite(now: Date) {
  return { pendingInviteAt: now } satisfies Prisma.UserUpdateInput;
}

type PasswordStore =Pick<Prisma.TransactionClient, "user" | "passwordResetToken">;

/**
 * Gives an existing account a known password. Every set-password link still outstanding stops
 * working: whoever holds one must not be able to replace the password just set.
 */
export async function setKnownPassword(
  db: PasswordStore,
  userId: string,
  passwordHash: string,
  now: Date = new Date(),
): Promise<void> {
  await retirePasswordTokens(db, userId, now);
  await db.user.update({ where: { id: userId }, data: knownPassword(passwordHash) });
}

/**
 * For the seeds: the account at `email` exists with this password afterwards, whoever held the
 * address before. `update` and `create` carry the other columns.
 */
export async function upsertWithKnownPassword(
  prisma: PrismaClient,
  args: {
    email: string;
    /** Named `hash`, not after the column, so callers stay clear of the one-writer test. */
    hash: string;
    update: Omit<Prisma.UserUncheckedUpdateInput, "passwordHash" | "pendingInviteAt" | "emailVerifiedAt">;
    create: Omit<Prisma.UserUncheckedCreateInput, "email" | "passwordHash" | "pendingInviteAt" | "emailVerifiedAt">;
  },
  now: Date = new Date(),
) {
  const { email, hash, update, create } = args;
  // One transaction: the upsert holds the account's row until the links are retired, so a link
  // redeemed at the same moment can't replace the password just written.
  return prisma.$transaction(async (tx) => {
    const user = await tx.user.upsert({
      where: { email },
      // Seed accounts count as having confirmed their address (QM-112).
      update: { ...update, ...knownPassword(hash), emailVerifiedAt: now },
      create: { ...create, email, ...knownPassword(hash), emailVerifiedAt: now },
    });
    await retirePasswordTokens(tx, user.id, now);
    return user;
  });
}
