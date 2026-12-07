import type { Prisma } from "../../../generated/prisma/client";

/**
 * Takes the account's row lock for the rest of the transaction. Whatever changes one account
 * (deletion, an operator invite or removal, setting a password) takes it first, so those can't
 * interleave, and always before touching the account's tokens, so they can't deadlock.
 */
export async function lockUserRow(tx: Prisma.TransactionClient, userId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
}
