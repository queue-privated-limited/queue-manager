import type { InviteOutcome, OperatorDto, OperatorStatus } from "@qm/shared";
import type { Prisma, PrismaClient } from "../../../generated/prisma/client";
import { deleteAccountData } from "../account/deleteAccount";
import { lockUserRow } from "../account/lockUser";
import { unknownPassword } from "../auth/accountPassword";
import { hashPassword, generateOpaqueToken } from "../auth/password";
import { issuePasswordToken, retirePasswordToken, retirePasswordTokens } from "../auth/passwordToken";
import { buildOperatorInviteEmail, INVITE_TTL_MS } from "../email/operatorInvite";
import { sendEmail } from "../email/resend";
import { isUniqueConstraintError } from "../prismaErrors";
import { workingAssignmentWhere, workingOperatorsWhere } from "../queue/access";

/** The user columns an operator row is built from; the token filter is "a link that still works". */
function operatorUserSelect(now: Date) {
  return {
    id: true,
    name: true,
    email: true,
    pendingInviteAt: true,
    passwordResetTokens: { where: { usedAt: null, expiresAt: { gt: now } }, select: { id: true }, take: 1 },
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

/** The operators who can run this location's queue now (removed ones are left out). */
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
  return rows.map((row) => toOperatorDto(row.user));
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

  // Only to decide whether a password hash is needed; hashing is slow by design, so it stays
  // outside the transaction. Nobody ever learns this password.
  const seen = await prisma.user.findUnique({ where: { email }, select: { id: true } });
  const unusablePasswordHash = seen ? null : await hashPassword(generateOpaqueToken(32));

  let committed: { refusal: InviteRefusal } | { operator: OperatorDto; rawToken: string | null };
  try {
    committed = await prisma.$transaction(async (tx) => {
      if (seen) await lockUserRow(tx, seen.id);
      const existing = await tx.user.findUnique({ where: { email } });
      // Not the account that was looked at and locked (it appeared, went away or was replaced
      // since): let the owner try again.
      if (existing?.id !== seen?.id) return { refusal: IN_PROGRESS };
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
            ...unknownPassword(unusablePasswordHash!, now),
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
