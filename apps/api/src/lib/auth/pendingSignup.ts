import type { RegisterRequest, VerifyEmailErrorCode } from "@qm/shared";
import type { PrismaClient } from "../../../generated/prisma/client";
import { buildSignupConfirmationEmail, SIGNUP_LINK_TTL_MS } from "../email/signupConfirmation";
import { sendEmail } from "../email/resend";
import { cancelInviteForConfirmedSignup } from "../operators/operators";
import { isUniqueConstraintError } from "../prismaErrors";
import { checkRateLimit, refundRateLimit } from "../rate-limit";
import { knownPassword } from "./accountPassword";
import { generateOpaqueToken, hashToken, verifyPassword } from "./password";

/**
 * QM-112: sign-up confirms the address before an account exists. A sign-up is kept as a
 * `PendingSignup`, not a `User`, so it holds no address: several may wait for one email, an
 * invite or another confirmed sign-up may take the address meanwhile, and it lapses when its
 * 24-hour link expires. The account is created only by someone who has the link (owns the
 * address) and knows the password chosen at sign-up (made it): `confirmPendingSignup`. A stranger
 * who signs up with someone else's address therefore can't get an account out of the owner's
 * click, and the owner's own sign-up has its own row and link, which the stranger's can't block.
 */

/** Confirmation emails one address gets an hour from one client IP, from sign-ups and resends. */
export const SIGNUP_EMAILS_PER_ADDRESS_IP_PER_HOUR = 5;
/** And from all IPs together: well above the per-IP cap, so one stranger can't use up the owner's. */
export const SIGNUP_EMAILS_PER_ADDRESS_PER_HOUR = 20;
/** Wrong passwords one sign-up's link accepts in 15 minutes before it answers 429. */
export const CONFIRM_FAILURES_PER_SIGNUP = 5;

/**
 * Takes a slot to email `email` a confirmation link for a request from `ip`; false when either
 * cap is used up. The per-IP slot is given back when the overall cap refuses, so a refused request
 * doesn't count twice.
 */
export function reserveSignupEmail(email: string, ip: string): boolean {
  const ipKey = `auth:signup-email:${email}:${ip}`;
  if (!checkRateLimit(ipKey, SIGNUP_EMAILS_PER_ADDRESS_IP_PER_HOUR, 60 * 60_000).allowed) return false;
  if (checkRateLimit(`auth:signup-email:${email}`, SIGNUP_EMAILS_PER_ADDRESS_PER_HOUR, 60 * 60_000).allowed) return true;
  refundRateLimit(ipKey);
  return false;
}

/** At most this many of an address's waiting sign-ups (newest first) are checked against a password. */
const MAX_PASSWORD_CHECKS = 10;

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

export type ConfirmSignupResult =
  | { ok: true; userId: string; email: string }
  | { ok: false; code: VerifyEmailErrorCode | "RATE_LIMITED" };

const failed = (code: VerifyEmailErrorCode | "RATE_LIMITED"): ConfirmSignupResult => ({ ok: false, code });

/**
 * Spends a sign-up confirmation link (QM-112) and creates the account, its address confirmed.
 * Needs the link (proof of the address) **and** the password chosen at sign-up (proof of who signed
 * up): the link alone never creates an account.
 *
 * - Unknown, used or expired link: refused with a code that says which, so the screen can say
 *   what to do next. Only the address's owner has the link, so this reveals nothing to others.
 * - Wrong password: `VERIFICATION_PASSWORD_MISMATCH`; after 5 in 15 minutes for one sign-up,
 *   `RATE_LIMITED`. Nothing changes, and the link keeps working for its own password.
 * - The address now has an account whose holder knows its password (someone confirmed first, or
 *   an invitee set a password): refused with `EMAIL_EXISTS`, and the sign-up is left to lapse.
 * - The address has an operator invite nobody accepted, live or lapsed: the invite is cancelled
 *   and audited (`cancelInviteForConfirmedSignup`), then the account is created.
 *
 * One transaction, holding the sign-up's row lock and then the existing account's, so two
 * confirmations of one link create one account and a racing set-password leaves one holder.
 */
export async function confirmPendingSignup(
  prisma: PrismaClient,
  rawToken: string,
  password: string,
  now: Date = new Date(),
): Promise<ConfirmSignupResult> {
  const pending = await prisma.pendingSignup.findUnique({ where: { tokenHash: hashToken(rawToken) } });
  if (!pending) return failed("VERIFICATION_LINK_INVALID");
  if (pending.usedAt) return failed("VERIFICATION_LINK_USED");
  if (pending.expiresAt <= now) return failed("VERIFICATION_LINK_EXPIRED");

  // Reserved before the slow check (so a burst can't all slip under the cap), given back on a match.
  const failKey = `auth:verify-email:fail:${pending.id}`;
  if (!checkRateLimit(failKey, CONFIRM_FAILURES_PER_SIGNUP, 15 * 60_000).allowed) return failed("RATE_LIMITED");
  if (!(await verifyPassword(password, pending.chosenPasswordHash))) return failed("VERIFICATION_PASSWORD_MISMATCH");
  refundRateLimit(failKey);

  const attempt = () =>
    prisma.$transaction(async (tx): Promise<ConfirmSignupResult> => {
      // The sign-up's row lock first, then the account's (`lockUserRow` in the cancel), the same
      // order every time; the second of two confirmations of one link waits here and sees it used.
      await tx.$queryRaw`SELECT id FROM "PendingSignup" WHERE id = ${pending.id} FOR UPDATE`;
      const current = await tx.pendingSignup.findUnique({ where: { id: pending.id }, select: { usedAt: true } });
      if (!current) return failed("VERIFICATION_LINK_INVALID");
      if (current.usedAt) return failed("VERIFICATION_LINK_USED");

      const existing = await tx.user.findUnique({ where: { email: pending.email }, select: { id: true } });
      if (existing && !(await cancelInviteForConfirmedSignup(tx, existing.id, now))) return failed("EMAIL_EXISTS");

      // The hash moves to the account; the sign-up row keeps no copy while it waits to be swept.
      await tx.pendingSignup.update({ where: { id: pending.id }, data: { usedAt: now, chosenPasswordHash: "" } });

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
    // An invite or another sign-up's confirmation created the address's account between the look
    // and the create; nothing was kept. Once more, deciding about that account under its lock.
    try {
      return await attempt();
    } catch (again) {
      if (isUniqueConstraintError(again)) return failed("EMAIL_EXISTS");
      throw again;
    }
  }
}
