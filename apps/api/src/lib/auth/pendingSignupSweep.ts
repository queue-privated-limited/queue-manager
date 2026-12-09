import type { PrismaClient } from "../../../generated/prisma/client";

/**
 * How long a sign-up is kept after its link expired or was used (QM-112): long enough for its
 * link to answer "expired" or "already used" rather than "doesn't work", and no longer, since it
 * holds the name, phone and password hash of someone who may never have confirmed.
 */
export const PENDING_SIGNUP_RETENTION_MS = 24 * 60 * 60 * 1000;

/**
 * Deletes sign-ups whose link expired more than a day ago (a used link's sign-up expires on the
 * same clock). Returns how many. Run by the after-response sweep in `lib/operators`.
 */
export async function deleteLapsedPendingSignups(prisma: Pick<PrismaClient, "pendingSignup">, now: Date = new Date()): Promise<number> {
  const { count } = await prisma.pendingSignup.deleteMany({
    where: { expiresAt: { lt: new Date(now.getTime() - PENDING_SIGNUP_RETENTION_MS) } },
  });
  return count;
}
