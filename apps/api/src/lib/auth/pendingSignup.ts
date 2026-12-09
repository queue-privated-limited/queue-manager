import type { RegisterRequest, VerifyEmailErrorCode } from "@qm/shared";
import type { PrismaClient } from "../../../generated/prisma/client";
import { buildSignupConfirmationEmail, SIGNUP_LINK_TTL_MS } from "../email/signupConfirmation";
import { sendEmail } from "../email/resend";
import { cancelInviteForConfirmedSignup } from "../operators/operators";
import { isUniqueConstraintError } from "../prismaErrors";
import { knownPassword } from "./accountPassword";
import { generateOpaqueToken, hashToken, verifyPassword } from "./password";

/**
 * QM-112: sign-up confirms the address before an account exists. A sign-up is kept as a
 * `PendingSignup`, not a `User`, so it holds no address: several may wait for one email, an
 * invite or another confirmed sign-up may take the address meanwhile, and it lapses when its
 * 24-hour link expires. Following the link creates the account (`confirmPendingSignup`).
 */

/** How many confirmation emails one address gets an hour, from sign-ups and resends together. */
export const SIGNUP_EMAILS_PER_ADDRESS_PER_HOUR = 5;
export const signupEmailKey = (email: string) => `auth:signup-email:${email}`;

/** At most this many of an address's waiting sign-ups are checked against a password. */
const MAX_PASSWORD_CHECKS = 5;

type SignupData = Omit<RegisterRequest, "password"> & { chosenPasswordHash: string };

/** Stores a sign-up waiting for confirmation; returns the raw token for its link, and nothing else holds it. */
export async function createPendingSignup(
  prisma: Pick<PrismaClient, "pendingSignup">,
  data: SignupData,
  now: Date = new Date(),
): Promise<string> {
  const rawToken = generateOpaqueToken(32);
  const { name, email, chosenPasswordHash, dob, phone, role, organizationName, category } = data;
  await prisma.pendingSignup.create({
    data: {
      name,
      email,
      chosenPasswordHash,
      dob: dob ? new Date(dob) : null,
      phone: phone ?? null,
      role,
      organizationName: role === "SERVICE_PROVIDER" ? (organizationName ?? null) : null,
      category: role === "SERVICE_PROVIDER" ? (category ?? null) : null,
      tokenHash: hashToken(rawToken),
      expiresAt: new Date(now.getTime() + SIGNUP_LINK_TTL_MS),
    },
  });
  return rawToken;
}

/**
 * The newest unexpired, unconfirmed sign-up for `email` made with this password, or null. The
 * password is what tells a person's own sign-up from one someone else made with their address.
 */
export async function findOwnPendingSignup(
  prisma: Pick<PrismaClient, "pendingSignup">,
  email: string,
  password: string,
  now: Date = new Date(),
): Promise<{ id: string } | null> {
  const waiting = await prisma.pendingSignup.findMany({
    where: { email, usedAt: null, expiresAt: { gt: now } },
    select: { id: true, chosenPasswordHash: true },
    orderBy: { createdAt: "desc" },
    take: MAX_PASSWORD_CHECKS,
  });
  for (const signup of waiting) {
    if (await verifyPassword(password, signup.chosenPasswordHash)) return { id: signup.id };
  }
  return null;
}

/**
 * Gives a waiting sign-up a new link: the previous one stops working, and the sign-up lives
 * another 24 hours from now. Returns the raw token, or null when it was confirmed meanwhile.
 */
export async function renewPendingSignupLink(
  prisma: Pick<PrismaClient, "pendingSignup">,
  id: string,
  now: Date = new Date(),
): Promise<string | null> {
  const rawToken = generateOpaqueToken(32);
  const { count } = await prisma.pendingSignup.updateMany({
    where: { id, usedAt: null },
    data: { tokenHash: hashToken(rawToken), expiresAt: new Date(now.getTime() + SIGNUP_LINK_TTL_MS) },
  });
  return count === 1 ? rawToken : null;
}

/**
 * Emails the confirmation link. Not awaited by callers, so a real sign-up doesn't answer
 * noticeably slower than a refused one. Never logs the token.
 */
export function sendSignupConfirmation(to: string, rawToken: string, logPrefix: string): void {
  const email = buildSignupConfirmationEmail({ to, token: rawToken });
  if (!email) {
    console.warn(`${logPrefix} confirmation email not sent: EMAIL_NOT_CONFIGURED (WEB_APP_URL)`);
    return;
  }
  void sendEmail(email).then((result) => {
    if (!result.ok) console.warn(`${logPrefix} confirmation email not sent: ${result.error}`);
  });
}

function slugifyOrg(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48);
  const suffix = Math.random().toString(36).slice(2, 8);
  return `${base || "org"}-${suffix}`;
}

export type ConfirmSignupResult = { ok: true; userId: string; email: string } | { ok: false; code: VerifyEmailErrorCode };

const failed = (code: VerifyEmailErrorCode): ConfirmSignupResult => ({ ok: false, code });

/**
 * Spends a sign-up confirmation link (QM-112) and creates the account, its address confirmed.
 *
 * - Unknown, used or expired link: refused with a code that says which, so the screen can say
 *   what to do next. Only the address's owner has the link, so this reveals nothing to others.
 * - The address now has an account whose holder knows its password (someone confirmed first, or
 *   an invitee set a password): refused with `EMAIL_EXISTS`, and the sign-up is left to lapse.
 * - The address has an operator invite nobody accepted, live or lapsed: the invite is cancelled
 *   and audited (`cancelInviteForConfirmedSignup`), then the account is created.
 *
 * One transaction: the existing account is decided under its row lock and the link is claimed
 * (`usedAt` set where it is still null), so two confirmations at once create one account.
 */
export async function confirmPendingSignup(prisma: PrismaClient, rawToken: string, now: Date = new Date()): Promise<ConfirmSignupResult> {
  const pending = await prisma.pendingSignup.findUnique({ where: { tokenHash: hashToken(rawToken) } });
  if (!pending) return failed("VERIFICATION_LINK_INVALID");
  if (pending.usedAt) return failed("VERIFICATION_LINK_USED");
  if (pending.expiresAt <= now) return failed("VERIFICATION_LINK_EXPIRED");

  const attempt = () =>
    prisma.$transaction(async (tx): Promise<ConfirmSignupResult> => {
      const existing = await tx.user.findUnique({ where: { email: pending.email }, select: { id: true } });
      if (existing && !(await cancelInviteForConfirmedSignup(tx, existing.id, now))) return failed("EMAIL_EXISTS");

      // The hash moves to the account; the sign-up row keeps no copy while it waits to be swept.
      const claimed = await tx.pendingSignup.updateMany({
        where: { id: pending.id, usedAt: null },
        data: { usedAt: now, chosenPasswordHash: "" },
      });
      if (claimed.count === 0) return failed("VERIFICATION_LINK_USED");

      const user = await tx.user.create({
        data: {
          name: pending.name,
          email: pending.email,
          ...knownPassword(pending.chosenPasswordHash),
          emailVerifiedAt: now,
          dob: pending.dob,
          phone: pending.phone,
          role: pending.role,
        },
      });
      if (pending.role === "SERVICE_PROVIDER" && pending.organizationName) {
        const org = await tx.organization.create({
          data: { name: pending.organizationName, slug: slugifyOrg(pending.organizationName) },
        });
        await tx.serviceProviderProfile.create({
          data: { userId: user.id, organizationId: org.id, category: pending.category ?? "General" },
        });
      }
      return { ok: true, userId: user.id, email: user.email };
    });

  try {
    return await attempt();
  } catch (err) {
    if (!isUniqueConstraintError(err)) throw err;
    // An invite or another confirmation created the address's account between the look and the
    // create; nothing was kept. Once more, deciding about that account under its lock.
    try {
      return await attempt();
    } catch (again) {
      if (isUniqueConstraintError(again)) return failed("EMAIL_EXISTS");
      throw again;
    }
  }
}
