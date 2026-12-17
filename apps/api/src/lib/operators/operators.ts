import { after } from "next/server";
import * as Sentry from "@sentry/nextjs";
import type { InviteOutcome, OperatorDto, OperatorStatus } from "@qm/shared";
import type { Prisma, PrismaClient } from "../../../generated/prisma/client";
import { deleteAccountData } from "../account/deleteAccount";
import { lockUserRow } from "../account/lockUser";
import { ERASED_ADDRESS, INVITE_ADDRESS_ENTITY, INVITE_REFUSED_ACTION, inviteAddressHash } from "../audit/inviteRefusal";
import { renewedInvite, unknownPassword } from "../auth/accountPassword";
import { deleteLapsedPendingSignups } from "../auth/pendingSignupSweep";
import { hashPassword, generateOpaqueToken } from "../auth/password";
import { issuePasswordToken, retirePasswordToken, retirePasswordTokens } from "../auth/passwordToken";
import { buildOperatorInviteEmail, INVITE_TTL_MS } from "../email/operatorInvite";
import { sendEmail } from "../email/resend";
import { isUniqueConstraintError } from "../prismaErrors";
import { workingAssignmentWhere, workingOperatorsWhere } from "../queue/access";

/** A set-password link that still works. */
const usableLinkWhere = (now: Date) => ({ usedAt: null, expiresAt: { gt: now } }) satisfies Prisma.PasswordResetTokenWhereInput;

async function hasUsableLink(db: Pick<Prisma.TransactionClient, "passwordResetToken">, userId: string, now: Date): Promise<boolean> {
  return (await db.passwordResetToken.count({ where: { userId, ...usableLinkWhere(now) } })) > 0;
}

/**
 * QM-104: an invite nobody accepted holds the address for 72 hours and no longer. It has lapsed
 * once the account is still waiting for its first password, the last invite was sent at least
 * INVITE_TTL_MS ago (every invite restarts that clock), and no set-password link still works.
 * The link condition matters for invites re-sent before `renewedInvite` existed: their
 * pending-invite time is the first invite's, but their latest link may still be live.
 * A lapsed invite counts as no account: the clinic's list leaves it out, another clinic may
 * invite the address afresh, and `sweepLapsedInvites` deletes it. (A confirmed sign-up takes the
 * address from any unaccepted invite, lapsed or not: `cancelInviteForConfirmedSignup`, QM-112.)
 */
export function inviteLapsed(invitedAt: Date | null, usableLink: boolean, now: Date): boolean {
  return invitedAt !== null && !usableLink && now.getTime() - invitedAt.getTime() >= INVITE_TTL_MS;
}

/** The same test on an account read from the database, its links counted with `db`. */
export async function isLapsedInvite(
  db: Pick<Prisma.TransactionClient, "passwordResetToken">,
  account: AccountState,
  now: Date,
): Promise<boolean> {
  return isUnacceptedInvite(account) && inviteLapsed(account.pendingInviteAt, await hasUsableLink(db, account.id, now), now);
}

/** The user columns an operator row is built from; the token filter is "a link that still works". */
function operatorUserSelect(now: Date) {
  return {
    id: true,
    name: true,
    email: true,
    pendingInviteAt: true,
    passwordResetTokens: { where: usableLinkWhere(now), select: { id: true }, take: 1 },
  } satisfies Prisma.UserSelect;
}

type OperatorUserRow = Prisma.UserGetPayload<{ select: ReturnType<typeof operatorUserSelect> }>;

/** Pending means no password has been set yet; the link that sets it may have run out. */
function operatorStatus(pendingInviteAt: Date | null, hasUsableLink: boolean): OperatorStatus {
  if (pendingInviteAt === null) return "ACTIVE";
  return hasUsableLink ? "INVITE_PENDING" : "INVITE_EXPIRED";
}

export function toOperatorDto(user: OperatorUserRow): OperatorDto {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    status: operatorStatus(user.pendingInviteAt, user.passwordResetTokens.length > 0),
  };
}

/**
 * The operators who can run this location's queue now (removed ones are left out), and the
 * people invited who may still accept (a lapsed invite is left out, QM-104).
 */
export async function listLocationOperators(
  prisma: PrismaClient,
  location: { id: string; organizationId: string },
  now: Date = new Date(),
): Promise<OperatorDto[]> {
  const rows = await prisma.locationOperator.findMany({
    where: workingOperatorsWhere(location),
    select: { user: { select: operatorUserSelect(now) } },
    orderBy: { user: { name: "asc" } },
  });
  return rows
    .filter(({ user }) => !inviteLapsed(user.pendingInviteAt, user.passwordResetTokens.length > 0, now))
    .map((row) => toOperatorDto(row.user));
}

type AccountState = { id: string; role: string; deletedAt: Date | null; pendingInviteAt: Date | null };

/** An operator account whose holder has never had a password they know: an invite, nothing more. */
export function isUnacceptedInvite(account: AccountState): boolean {
  return account.role === "OPERATOR" && account.deletedAt === null && account.pendingInviteAt !== null;
}

/**
 * Deletes an invite nobody accepted (QM-104) the way any account is deleted
 * (`deleteAccountData`): its links and assignments go with it, the invitee's email leaves the
 * invite's audit row, and the address is free. An `OPERATOR_INVITE_CANCELLED` row records why,
 * with the inviting organization and no email. The caller holds the account's row lock.
 */
async function cancelInvite(
  tx: Prisma.TransactionClient,
  account: { id: string; operatorOrganizationId: string | null },
  reason: "LAPSED" | "ADDRESS_REGISTERED",
  now: Date,
): Promise<void> {
  await tx.auditLog.create({
    data: {
      actorId: null,
      action: "OPERATOR_INVITE_CANCELLED",
      entityType: "User",
      entityId: account.id,
      metadata: { reason, organizationId: account.operatorOrganizationId },
    },
  });
  // Refused invites to this address stay matchable: the address's owner did not delete anything,
  // and those rows may be evidence of the abuse this cleanup answers. Retention erases them later.
  await deleteAccountData(tx, account.id, now, { keepRefusedInviteTrail: true });
}

/**
 * A sign-up whose holder has just confirmed the address (QM-112) takes it from an invite nobody
 * accepted, live or lapsed: only the address's owner can confirm, so this can't be used to
 * disrupt a clinic's onboarding. The invite is cancelled and audited (`OPERATOR_INVITE_CANCELLED`,
 * reason `ADDRESS_REGISTERED`). Runs inside the confirmation's transaction, before the new account
 * is created, and decides under the account's row lock (the lock reset-password takes before it
 * sets a password). Returns false when the account is not an unaccepted invite there (the invitee
 * set a password, or it was never an invite): it is not touched, and the address stays taken.
 */
export async function cancelInviteForConfirmedSignup(tx: Prisma.TransactionClient, userId: string, now: Date): Promise<boolean> {
  await lockUserRow(tx, userId);
  const account = await tx.user.findUnique({ where: { id: userId } });
  // Gone already (swept, or removed by its clinic): the address is free, or the create reports it taken.
  if (!account) return true;
  if (!isUnacceptedInvite(account)) return false;
  await cancelInvite(tx, account, "ADDRESS_REGISTERED", now);
  return true;
}

/** Deletes the account if it is a lapsed invite, deciding under its row lock; true when it did. */
async function cancelIfLapsed(tx: Prisma.TransactionClient, userId: string, now: Date): Promise<boolean> {
  await lockUserRow(tx, userId);
  const account = await tx.user.findUnique({ where: { id: userId } });
  if (!account || !(await isLapsedInvite(tx, account, now))) return false;
  await cancelInvite(tx, account, "LAPSED", now);
  return true;
}

/** How many lapsed invites one sweep deletes at most; the next sweep takes the rest. */
const SWEEP_BATCH = 20;

/**
 * Deletes lapsed invites (QM-104), oldest first, each in its own transaction; returns how many.
 * There is no scheduler: `sweepLapsedInvitesAfterResponse` runs this after ordinary requests.
 */
export async function sweepLapsedInvites(prisma: PrismaClient, now: Date = new Date()): Promise<number> {
  const candidates = await prisma.user.findMany({
    where: {
      role: "OPERATOR",
      deletedAt: null,
      pendingInviteAt: { lte: new Date(now.getTime() - INVITE_TTL_MS) },
      passwordResetTokens: { none: usableLinkWhere(now) },
    },
    select: { id: true },
    orderBy: { pendingInviteAt: "asc" },
    take: SWEEP_BATCH,
  });
  let cancelled = 0;
  for (const { id } of candidates) {
    if (await prisma.$transaction((tx) => cancelIfLapsed(tx, id, now))) cancelled += 1;
  }
  return cancelled;
}

/** How long a refused invite's audit row keeps the address's hash (QM-104). */
export const REFUSED_ADDRESS_RETENTION_DAYS = 90;

/**
 * Erases the address hash from refused-invite rows older than the retention period, keeping who
 * tried, the clinic, the location and the reason. Returns how many rows it changed.
 */
export async function eraseOldRefusedAddresses(prisma: Pick<PrismaClient, "auditLog">, now: Date = new Date()): Promise<number> {
  const { count } = await prisma.auditLog.updateMany({
    where: {
      action: INVITE_REFUSED_ACTION,
      entityType: INVITE_ADDRESS_ENTITY,
      entityId: { not: ERASED_ADDRESS },
      createdAt: { lt: new Date(now.getTime() - REFUSED_ADDRESS_RETENTION_DAYS * 24 * 60 * 60 * 1000) },
    },
    data: { entityId: ERASED_ADDRESS },
  });
  return count;
}

/** At most one sweep per API process in this long. */
const SWEEP_INTERVAL_MS = 10 * 60_000;
let lastSweepAt = 0;

/**
 * Runs `sweepLapsedInvites` once the response has gone out, at most every 10 minutes per API
 * process, then `eraseOldRefusedAddresses` and `deleteLapsedPendingSignups` (QM-112). Sign-up,
 * sign-up confirmation, invites and the operator list call it, so all three happen without a cron
 * job, but only while those endpoints get traffic. Until a sweep reaches one, a lapsed invite
 * already behaves as gone: other clinics' invites take the address, and the list leaves it out;
 * a lapsed sign-up's link already answers that it expired.
 */
export function sweepLapsedInvitesAfterResponse(prisma: PrismaClient): void {
  const now = Date.now();
  if (now - lastSweepAt < SWEEP_INTERVAL_MS) return;
  after(async () => {
    // Separately, so a failed sweep doesn't skip the retention erasure.
    try {
      const cancelled = await sweepLapsedInvites(prisma);
      if (cancelled > 0) console.info(`[operators] deleted ${cancelled} lapsed operator invite(s)`);
    } catch (err) {
      Sentry.captureException(err);
    }
    try {
      await eraseOldRefusedAddresses(prisma);
    } catch (err) {
      Sentry.captureException(err);
    }
    try {
      await deleteLapsedPendingSignups(prisma);
    } catch (err) {
      Sentry.captureException(err);
    }
  });
  // Only once the sweep is scheduled, so a failure to schedule doesn't skip the next one.
  lastSweepAt = now;
}

export function resetInviteSweepForTests(): void {
  lastSweepAt = 0;
}

/** Why an invite was refused, as its audit row records it (QM-104). */
export type InviteRefusalReason =
  | InviteRefusal["code"]
  | "FORBIDDEN"
  | "LOCATION_NOT_FOUND"
  | "RATE_LIMITED_OWNER"
  | "RATE_LIMITED_ADDRESS"
  | "RATE_LIMITED_ADDRESS_ALL_CLINICS"
  | "RATE_LIMITED_UNREVIEWED_CLINIC";

/**
 * Records a refused invite (QM-104): who tried, for which organization and location, and why.
 * The address is kept only as its keyed hash (`inviteAddressHash`), never as text.
 */
export async function recordInviteRefusal(
  prisma: Pick<PrismaClient, "auditLog">,
  input: { actorId: string; organizationId: string | null; locationId: string; email: string; reason: InviteRefusalReason },
): Promise<void> {
  const { actorId, organizationId, locationId, email, reason } = input;
  await prisma.auditLog.create({
    data: {
      actorId,
      action: INVITE_REFUSED_ACTION,
      entityType: INVITE_ADDRESS_ENTITY,
      entityId: inviteAddressHash(email),
      metadata: { reason, organizationId, locationId },
    },
  });
}

export type InviteRefusal = {
  code: "ACCOUNT_DELETED" | "ROLE_CONFLICT" | "OPERATOR_AT_ANOTHER_CLINIC" | "ALREADY_OPERATOR" | "INVITE_IN_PROGRESS";
  message: string;
};

export type InviteResult =
  | { ok: true; operator: OperatorDto; outcome: InviteOutcome }
  | { ok: false; refusal: InviteRefusal };

const refusal = (code: InviteRefusal["code"], message: string): InviteRefusal => ({ code, message });

const IN_PROGRESS = refusal("INVITE_IN_PROGRESS", "This person is being invited right now. Wait a moment, then check the list.");

type ExistingAccount = {
  id: string;
  role: string;
  deletedAt: Date | null;
  pendingInviteAt: Date | null;
  operatorOrganizationId: string | null;
};

/**
 * The organization an operator account belongs to: the one that invited it. It is a fact about
 * the account, so it doesn't change when an assignment goes inactive or a location is deleted.
 *
 * An account from before ownership was recorded gets it from every assignment it has ever had,
 * inactive ones and ones at deleted locations included: all with one organization means it
 * belongs there, and that is recorded now. With no assignment, or assignments at several
 * organizations, nobody can tell, so the answer is null and no one may claim the account.
 */
export async function operatorOwner(tx: Prisma.TransactionClient, account: ExistingAccount): Promise<string | null> {
  if (account.operatorOrganizationId) return account.operatorOrganizationId;
  const assignments = await tx.locationOperator.findMany({
    where: { userId: account.id },
    select: { location: { select: { organizationId: true } } },
  });
  const [owner, ...others] = [...new Set(assignments.map((a) => a.location.organizationId))];
  if (!owner || others.length > 0) return null;
  await tx.user.update({ where: { id: account.id }, data: { operatorOrganizationId: owner } });
  return owner;
}

/** Why this existing account can't be made an operator of the location, or null when it can. */
async function refusalForExisting(
  tx: Prisma.TransactionClient,
  account: ExistingAccount,
  organizationId: string,
  locationId: string,
): Promise<InviteRefusal | null> {
  if (account.deletedAt) {
    return refusal("ACCOUNT_DELETED", "This account was deactivated and can't be invited. Use a different email address.");
  }
  if (account.role !== "OPERATOR") {
    return refusal(
      "ROLE_CONFLICT",
      "This email already has a visitor or clinic owner account, which can't be turned into an operator. Ask them for a different email address.",
    );
  }
  // Another clinic must not gain a login it didn't create, or grant a stranger access by
  // mistyping an address, without that person doing anything.
  if ((await operatorOwner(tx, account)) !== organizationId) {
    return refusal(
      "OPERATOR_AT_ANOTHER_CLINIC",
      "This email already has an operator account that doesn't belong to your clinic. Ask them for a different email address.",
    );
  }
  if (account.pendingInviteAt === null) {
    const here = await tx.locationOperator.findFirst({
      where: { userId: account.id, locationId, isActive: true },
      select: { id: true },
    });
    if (here) return refusal("ALREADY_OPERATOR", "This person is already an operator at this location.");
  }
  return null;
}

/**
 * Adds `email` as an operator of the location (QM-67). The caller has already checked that the
 * actor owns the location.
 *
 * - No account yet: one is created with a password nobody knows and a 72-hour, single-use
 *   set-password link is emailed. The token never leaves this function except inside that email.
 * - An operator who has not set a password yet (first link expired, lost or never delivered):
 *   earlier links stop working and a fresh one is emailed.
 * - An operator of this organization who has a password: assigned (or reactivated after a
 *   removal); nothing is emailed and their password is untouched.
 * - Refused, never converted or taken over: a visitor or clinic-owner account, and an operator
 *   account that belongs to another organization or to nobody that can be told (`operatorOwner`).
 *
 * The account is read and checked inside the transaction, under its row lock, so a password set
 * or another invite at the same moment can't leave two working links or an operator in two clinics.
 */
export async function inviteOperator(
  prisma: PrismaClient,
  input: { actorId: string; organizationId: string; locationId: string; name: string; email: string },
  now: Date = new Date(),
): Promise<InviteResult> {
  const { actorId, organizationId, locationId, name, email } = input;

  // The account to lock, and whether a new one will need a password hash. Hashing is slow by
  // design (scrypt), so it stays outside the transaction, and it runs only when an account is
  // created (QM-185): up front for a new address, and for another clinic's lapsed invite only once
  // the transaction has found one. A refused invite or a fresh link for an existing account hashes
  // nothing. Nobody ever learns this password.
  const seen = await prisma.user.findUnique({ where: { email }, select: { id: true } });
  let unusablePasswordHash = seen ? null : await hashPassword(generateOpaqueToken(32));

  type Committed = { refusal: InviteRefusal } | { operator: OperatorDto; rawToken: string | null };
  let committed: Committed | { needsPasswordHash: true };
  try {
    // At most twice: a run that would replace a lapsed invite without a hash stops before changing
    // anything but the account's owner (`operatorOwner`, recorded either way), and the next run has one.
    for (;;) {
      const newAccountHash = unusablePasswordHash;
      committed = await prisma.$transaction(async (tx): Promise<Committed | { needsPasswordHash: true }> => {
        if (seen) await lockUserRow(tx, seen.id);
        let existing = await tx.user.findUnique({ where: { email } });
        // Not the account that was looked at and locked (it appeared, went away or was replaced
        // since): let the owner try again.
        if (existing?.id !== seen?.id) return { refusal: IN_PROGRESS };
        // QM-104: another clinic's invite that lapsed no longer holds the address. Its own clinic
        // just invites again below (fresh link, same account).
        if (
          existing &&
          (await isLapsedInvite(tx, existing, now)) &&
          (await operatorOwner(tx, existing)) !== organizationId
        ) {
          if (newAccountHash === null) return { needsPasswordHash: true };
          await cancelInvite(tx, existing, "LAPSED", now);
          existing = null;
        }
        if (existing) {
          const refused = await refusalForExisting(tx, existing, organizationId, locationId);
          if (refused) return { refusal: refused };
        }

        const user =
          existing ??
          (await tx.user.create({
            data: {
              name,
              email,
              ...unknownPassword(newAccountHash!, now),
              role: "OPERATOR",
              operatorOrganizationId: organizationId,
            },
          }));

        await tx.locationOperator.upsert({
          where: { locationId_userId: { locationId, userId: user.id } },
          update: { isActive: true },
          create: { locationId, userId: user.id, isActive: true },
        });

        let rawToken: string | null = null;
        if (user.pendingInviteAt !== null) {
          // The invite's 72 hours (QM-104) start again with the new link.
          if (existing) await tx.user.update({ where: { id: user.id }, data: renewedInvite(now) });
          await retirePasswordTokens(tx, user.id, now);
          rawToken = await issuePasswordToken(tx, user.id, INVITE_TTL_MS, now);
        }

        await tx.auditLog.create({
          data: {
            actorId,
            action: "OPERATOR_INVITED",
            entityType: "LocationOperator",
            entityId: `${locationId}:${user.id}`,
            metadata: { email, locationId },
          },
        });

        return {
          operator: {
            id: user.id,
            name: user.name,
            email: user.email,
            status: operatorStatus(user.pendingInviteAt, rawToken !== null),
          },
          rawToken,
        };
      });
      if (!("needsPasswordHash" in committed)) break;
      unusablePasswordHash = await hashPassword(generateOpaqueToken(32));
    }
  } catch (err) {
    // Two invites for the same new address at once: the other one created the account.
    if (isUniqueConstraintError(err)) return { ok: false, refusal: IN_PROGRESS };
    throw err;
  }

  if ("refusal" in committed) return { ok: false, refusal: committed.refusal };
  const { operator, rawToken } = committed;
  if (!rawToken) return { ok: true, operator, outcome: "ASSIGNED" };

  // Awaited, unlike the reset email: the owner is signed in and needs to know if it wasn't sent.
  const message = buildOperatorInviteEmail({ to: email, token: rawToken });
  const sent = message ? await sendEmail(message) : ({ ok: false, error: "EMAIL_NOT_CONFIGURED (WEB_APP_URL)" } as const);
  if (sent.ok) return { ok: true, operator, outcome: "INVITE_SENT" };

  // Nobody received the link, so it must not stay usable or show as a pending invite. Only this
  // link: one the invitee asked for themselves in the meantime is theirs to use.
  console.warn(`[invite-operator] invite email not sent: ${sent.error}`);
  await retirePasswordToken(prisma, rawToken);
  return {
    ok: true,
    operator: { ...operator, status: "INVITE_EXPIRED" },
    outcome: "INVITE_NOT_SENT",
  };
}

/**
 * Removes an operator from a location (QM-67): the assignment goes inactive, every session of
 * theirs is revoked, and an audit row is written, in one transaction. Returns false when they
 * are not an active operator there. Access ends at once because every staff check reads
 * `isActive`; the caller then ends their open stream with `publishStaffAccessRevoked`.
 *
 * An account that never set a password and has no working assignment left (active, at a location
 * that still exists, in its own organization) is deleted the way any account is
 * (`deleteAccountData`): its invite link must not work any more, the address is free again for
 * its real owner to register, and the email leaves the invite's audit row.
 */
export async function removeOperator(
  prisma: PrismaClient,
  input: { actorId: string; locationId: string; userId: string },
  now: Date = new Date(),
): Promise<boolean> {
  const { actorId, locationId, userId } = input;
  const activeHere = { locationId, userId, isActive: true };
  // `userId` comes from the caller: don't hold a lock on an account that isn't this location's
  // operator. This look decides nothing; the update under the lock below does.
  if (!(await prisma.locationOperator.findFirst({ where: activeHere, select: { id: true } }))) return false;

  return prisma.$transaction(async (tx) => {
    await lockUserRow(tx, userId);
    const removed = await tx.locationOperator.updateMany({ where: activeHere, data: { isActive: false } });
    if (removed.count === 0) return false;

    await tx.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: now } });

    await tx.auditLog.create({
      data: {
        actorId,
        action: "OPERATOR_REMOVED",
        entityType: "LocationOperator",
        entityId: `${locationId}:${userId}`,
        // No email here, so an account deletion has nothing to scrub from this row.
        metadata: { locationId },
      },
    });

    const canStillWork = await tx.locationOperator.count({ where: workingAssignmentWhere(userId) });
    if (canStillWork === 0) {
      const account = await tx.user.findUnique({ where: { id: userId }, select: { role: true, pendingInviteAt: true } });
      if (account?.role === "OPERATOR" && account.pendingInviteAt !== null) await deleteAccountData(tx, userId, now);
    }
    return true;
  });
}
