import type { RegisterRequest, VerifyEmailErrorCode } from "@qm/shared";
import type { Prisma, PrismaClient } from "../../../generated/prisma/client";
import { buildSignupConfirmationEmail, SIGNUP_LINK_TTL_MS } from "../email/signupConfirmation";
import { sendEmail } from "../email/resend";
import { cancelInviteForConfirmedSignup, isUnacceptedInvite } from "../operators/operators";
import { isDeadlockError, isUniqueConstraintError } from "../prismaErrors";
import { checkRateLimit, refundRateLimit } from "../rate-limit";
import { knownPassword } from "./accountPassword";
import { generateOpaqueToken, hashPassword, hashToken, verifyPassword } from "./password";

/**
 * QM-112: sign-up confirms the address before an account exists. A sign-up is kept as a
 * `PendingSignup`, not a `User`, so it holds no address: a few may wait for one email, an invite
 * or another confirmed sign-up may take the address meanwhile, and it lapses when its 24-hour link
 * expires. The account is created only by someone who has the link (owns the address) and knows
 * the password chosen at sign-up (made it): `confirmPendingSignup`. A stranger who signs up with
 * someone else's address therefore can't get an account out of the owner's click.
 *
 * Bounds, so a flood for one address can't grow storage, emails or password checks:
 * - an address has at most `MAX_LIVE_SIGNUPS_PER_ADDRESS` waiting sign-ups; past that a new one
 *   isn't stored (or emailed) and the answer is the same. Each stored sign-up is emailed once;
 * - one client IP stores at most `SIGNUPS_STORED_PER_IP_PER_HOUR`, across all addresses;
 * - login and resend check a password against those few sign-ups only, so none is out of reach;
 * - a resend needs the sign-up's password and has its own budget per sign-up, which strangers
 *   can't spend; it doesn't extend the sign-up's life, so every waiting sign-up lapses within 24
 *   hours of being made. That is the longest one round of strangers' sign-ups can keep the owner
 *   from storing their own.
 * The rate limits are in memory per API instance, like the rest of the API's (QM-72 moves them).
 */

/**
 * Waiting (unconfirmed, unexpired) sign-ups one address may have.
 *
 * Accepted risk (recorded decision, QM-112): when strangers fill an address's slots, its owner
 * can't store a sign-up until those lapse, at most 24 hours later (a resend doesn't extend them).
 * A distributed attacker who refills the slots as they lapse can keep doing so, a day at a time.
 * The owner's own sign-up, once stored, can't be displaced.
 */
export const MAX_LIVE_SIGNUPS_PER_ADDRESS = 3;
/** Sign-ups one client IP may store an hour, whatever the address. */
export const SIGNUPS_STORED_PER_IP_PER_HOUR = 20;
/** New links one waiting sign-up may be sent an hour (resend, which needs its password). */
export const RESENDS_PER_SIGNUP_PER_HOUR = 3;
/** Wrong passwords one sign-up's link accepts in 15 minutes before it answers 429. */
export const CONFIRM_FAILURES_PER_SIGNUP = 5;

const liveSignups = (email: string, now: Date) => ({ email, usedAt: null, expiresAt: { gt: now } });

/**
 * Stores a sign-up waiting for confirmation and returns the raw token for its link (nothing else
 * holds it), or null when it isn't stored: the client IP's hourly budget is spent, or the address
 * already has `MAX_LIVE_SIGNUPS_PER_ADDRESS` waiting. The caller answers the same either way.
 *
 * Count and insert run under a transaction-scoped advisory lock on the address, so concurrent
 * sign-ups for one address can't exceed the cap. The IP's slot is taken only once the address has
 * room, and given back if the insert fails.
 */
export async function storePendingSignup(
  prisma: PrismaClient,
  data: SignupData,
  ip: string,
  now: Date = new Date(),
): Promise<string | null> {
  const ipKey = `auth:signup-store:${ip}`;
  let ipSlotTaken = false;
  try {
    return await prisma.$transaction(async (tx) => {
      // `data.email` is already trimmed and lower-cased by `RegisterRequestSchema`; confirmation
      // takes the same lock.
      await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${`pending-signup:${data.email}`}))`;
      const waiting = await tx.pendingSignup.count({ where: liveSignups(data.email, now) });
      if (waiting >= MAX_LIVE_SIGNUPS_PER_ADDRESS) return null;
      if (!checkRateLimit(ipKey, SIGNUPS_STORED_PER_IP_PER_HOUR, 60 * 60_000).allowed) return null;
      ipSlotTaken = true;
      return createPendingSignup(tx, data, now);
    });
  } catch (err) {
    if (ipSlotTaken) refundRateLimit(ipKey);
    throw err;
  }
}

/** Takes one of a waiting sign-up's hourly resends; false when they're used up. */
export function reserveResend(signupId: string): boolean {
  return checkRateLimit(`auth:signup-resend:${signupId}`, RESENDS_PER_SIGNUP_PER_HOUR, 60 * 60_000).allowed;
}

type SignupData = Omit<RegisterRequest, "password"> & { chosenPasswordHash: string };

/** Stores a sign-up with no checks (`storePendingSignup` checks); returns the raw token for its link. */
export async function createPendingSignup(
  prisma: Pick<Prisma.TransactionClient, "pendingSignup">,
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

/** A hash nobody's password matches, so `findOwnPendingSignup` can do the same work every time. */
let paddingHash: Promise<string> | null = null;
const getPaddingHash = () => (paddingHash ??= hashPassword(generateOpaqueToken(16)));
// Made at load, so an instance's first padded check isn't slower than the rest.
void getPaddingHash();

/** Runs `count` password checks that can't match: the cost of checking a sign-up, without one. */
export async function padPasswordChecks(password: string, count: number): Promise<void> {
  const hash = await getPaddingHash();
  for (let i = 0; i < count; i += 1) await verifyPassword(password, hash);
}

/**
 * The waiting sign-up for `email` made with this password, or null. The password is what tells a
 * person's own sign-up from one someone else made with their address. At most
 * `MAX_LIVE_SIGNUPS_PER_ADDRESS` are checked, oldest first, so the work is bounded and a sign-up
 * stored later can't push an earlier one out of reach.
 *
 * Always does exactly `MAX_LIVE_SIGNUPS_PER_ADDRESS` password checks (every sign-up, then padding),
 * so how long it takes doesn't show how many sign-ups wait for the address, or which matched.
 */
export async function findOwnPendingSignup(
  prisma: Pick<PrismaClient, "pendingSignup">,
  email: string,
  password: string,
  now: Date = new Date(),
): Promise<{ id: string } | null> {
  const waiting = await prisma.pendingSignup.findMany({
    where: liveSignups(email, now),
    select: { id: true, chosenPasswordHash: true },
    orderBy: { createdAt: "asc" },
    take: MAX_LIVE_SIGNUPS_PER_ADDRESS,
  });
  let match: { id: string } | null = null;
  for (const signup of waiting) {
    if ((await verifyPassword(password, signup.chosenPasswordHash)) && !match) match = { id: signup.id };
  }
  await padPasswordChecks(password, MAX_LIVE_SIGNUPS_PER_ADDRESS - waiting.length);
  return match;
}

/**
 * Gives a waiting sign-up a new link: the previous one stops working. The sign-up still lapses when
 * it would have (24 hours after it was made), so resending can't keep one alive to hold the
 * address. Returns the raw token, or null when it was confirmed or lapsed meanwhile.
 */
export async function renewPendingSignupLink(
  prisma: Pick<PrismaClient, "pendingSignup">,
  id: string,
  now: Date = new Date(),
): Promise<string | null> {
  const rawToken = generateOpaqueToken(32);
  const { count } = await prisma.pendingSignup.updateMany({
    where: { id, usedAt: null, expiresAt: { gt: now } },
    data: { tokenHash: hashToken(rawToken) },
  });
  return count === 1 ? rawToken : null;
}

/**
 * Emails the confirmation link. Not awaited by callers, so a real sign-up doesn't answer
 * noticeably slower than a refused one. Never logs the token.
 */
export async function sendSignupConfirmation(to: string, rawToken: string, logPrefix: string): Promise<void> {
  const email = buildSignupConfirmationEmail({ to, token: rawToken });
  if (!email) {
    console.warn(`${logPrefix} confirmation email not sent: EMAIL_NOT_CONFIGURED (WEB_APP_URL)`);
    return;
  }
  // `sendEmail` reports failures in its result and never rejects.
  const result = await sendEmail(email);
  if (!result.ok) console.warn(`${logPrefix} confirmation email not sent: ${result.error}`);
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
  /** `organizationId`: the clinic a SERVICE_PROVIDER's confirmation created (QM-81: under review). */
  | { ok: true; userId: string; email: string; organizationId: string | null }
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
      // The address's lock first (the one sign-up takes to count), then the sign-up's row, then
      // the account's (`lockUserRow` in the cancel), the same order every time. Confirmations for
      // one address take turns: the second of two for one link sees it used, and one for another
      // sign-up to the address finds it removed (see below).
      await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${`pending-signup:${pending.email}`}))`;
      await tx.$queryRaw`SELECT id FROM "PendingSignup" WHERE id = ${pending.id} FOR UPDATE`;
      const current = await tx.pendingSignup.findUnique({ where: { id: pending.id }, select: { usedAt: true } });
      if (!current) return failed("VERIFICATION_LINK_INVALID");
      if (current.usedAt) return failed("VERIFICATION_LINK_USED");

      // An account whose holder knows its password refuses without its row lock: deleting such an
      // account locks its row and then this address's sign-ups, the other order, so waiting for
      // it here could deadlock. Only an unaccepted invite is locked (in the cancel), and deleting
      // one never touches sign-ups. If it was accepted meanwhile, the cancel sees that and refuses.
      const existing = await tx.user.findUnique({
        where: { email: pending.email },
        select: { id: true, role: true, deletedAt: true, pendingInviteAt: true },
      });
      if (existing && !isUnacceptedInvite(existing)) return failed("EMAIL_EXISTS");
      if (existing && !(await cancelInviteForConfirmedSignup(tx, existing.id, now))) return failed("EMAIL_EXISTS");

      // The sign-up's data moves to the account. Its row stays only so a second click can say
      // "already used" until the sweep, keeping nothing about the person: not the password hash,
      // not even the address. The address's other waiting sign-ups go: once the account exists
      // they could never be confirmed, and they must not outlive it (deleting the account and
      // then confirming one of them would bring it back).
      await tx.pendingSignup.update({
        where: { id: pending.id },
        data: {
          usedAt: now,
          chosenPasswordHash: "",
          email: "",
          name: "",
          dob: null,
          phone: null,
          organizationName: null,
          category: null,
        },
      });
      await tx.pendingSignup.deleteMany({ where: { email: pending.email } });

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
      let organizationId: string | null = null;
      if (pending.role === "SERVICE_PROVIDER" && pending.organizationName) {
        // QM-81: created PENDING (the column's default): hidden from visitors until the founder
        // approves it with the review-clinics script.
        const org = await tx.organization.create({
          data: { name: pending.organizationName, slug: slugifyOrg(pending.organizationName) },
        });
        await tx.serviceProviderProfile.create({
          data: { userId: user.id, organizationId: org.id, category: pending.category ?? "General" },
        });
        organizationId = org.id;
      }
      return { ok: true, userId: user.id, email: user.email, organizationId };
    });

  try {
    return await attempt();
  } catch (err) {
    if (!isUniqueConstraintError(err) && !isDeadlockError(err)) throw err;
    // An invite or another sign-up's confirmation created the address's account between the look
    // and the create, or (rarely) an invite read as unaccepted was accepted and its account deleted
    // meanwhile, and Postgres broke the resulting lock cycle. Nothing was kept: once more.
    try {
      return await attempt();
    } catch (again) {
      if (isUniqueConstraintError(again)) return failed("EMAIL_EXISTS");
      throw again;
    }
  }
}
