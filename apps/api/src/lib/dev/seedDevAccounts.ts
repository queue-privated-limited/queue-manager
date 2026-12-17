import type { PrismaClient } from "../../../generated/prisma/client";
import { upsertWithKnownPassword } from "../auth/accountPassword";
import { verifyPassword } from "../auth/password";
import type { DevVisitor } from "./devClinics";

/**
 * The dev seed's account steps (QM-85), apart from `prisma/seed-dev.ts` so tests can run them
 * against a database.
 */

/**
 * The demo addresses are guessable, so someone may have registered one. The seed is about to give
 * that row a staff role and the demo password. A row that does not already hold the demo role and
 * the demo password is not ours yet: sign out whoever holds it first, so a session opened before
 * the takeover can't ride along (QM-88). Accounts already on the demo password keep their
 * sessions, so a deploy does not sign testers out.
 */
export async function signOutUnlessDemoAccount(
  prisma: PrismaClient,
  email: string,
  role: "USER" | "OPERATOR" | "SERVICE_PROVIDER",
  demoPassword: string,
) {
  const existing = await prisma.user.findUnique({
    where: { email },
    select: { id: true, role: true, passwordHash: true },
  });
  if (!existing) return;
  const isDemoAccount = existing.role === role && (await verifyPassword(demoPassword, existing.passwordHash));
  if (!isDemoAccount) {
    await prisma.refreshToken.updateMany({
      where: { userId: existing.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }
}

/**
 * The testers' demo visitor and the e2e suite's own (QM-200), on the demo password. The phone is
 * set on every run, not only on creation: an account seeded without one (the e2e visitor before
 * QM-205), or whose phone a tester changed, gets the seeded phone back, so it can join a queue.
 */
export async function seedDevVisitors(
  prisma: PrismaClient,
  visitors: readonly DevVisitor[],
  /** `hash` is the demo password's hash, handed to `upsertWithKnownPassword` (its own argument name). */
  { demoPassword, hash }: { demoPassword: string; hash: string },
) {
  for (const visitor of visitors) {
    await signOutUnlessDemoAccount(prisma, visitor.email, "USER", demoPassword);
    await upsertWithKnownPassword(prisma, {
      email: visitor.email,
      hash,
      update: { role: "USER", phone: visitor.phone, isVerified: true, deletedAt: null },
      create: {
        name: visitor.name,
        phone: visitor.phone,
        role: "USER",
        isVerified: true,
      },
    });
  }
}
