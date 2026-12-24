import { Prisma } from "../../../generated/prisma/client";
import { ERASED_ADDRESS, INVITE_ADDRESS_ENTITY, INVITE_REFUSED_ACTION, inviteAddressHash } from "../audit/inviteRefusal";
import { escapeLike } from "../escapeLike";
import { ACTIVE_QUEUE_STATUSES } from "@qm/shared";
import { lockUserRow } from "./lockUser";

/** Shown on anonymised queue history after an account is deleted (QM-50). */
export const DELETED_PATIENT_NAME = "Deleted user";

export type DeleteAccountResult = {
  cancelledEntries: number;
  anonymizedEntries: number;
  /** Queues that lost an active ticket: the caller refreshes them after commit. */
  affectedQueues: Array<{ locationId: string; queueDate: Date }>;
};

/**
 * Delete an account and everything that identifies its owner (QM-50), inside the caller's
 * transaction. Queue history is kept only as anonymous rows so clinics' totals stay right.
 *
 * The user row's own relations do the rest: refresh and reset tokens, staff assignments
 * and the provider profile cascade; queue entries keep their row with userId set to null;
 * audit entries keep their row with actorId set to null.
 */
export async function deleteAccountData(
  tx: Prisma.TransactionClient,
  userId: string,
  now: Date = new Date(),
  options: { keepRefusedInviteTrail?: boolean } = {},
): Promise<DeleteAccountResult> {
  // The id goes into prefix and suffix matches below; an empty one would match other accounts' rows.
  if (!userId) throw new Error("deleteAccountData needs a user id");
  // Lock the user row first. A concurrent queue join's foreign-key check waits on this lock,
  // so it can't slip a new, un-anonymised entry in between the scrub and the delete.
  await lockUserRow(tx, userId);

  const activeWhere = { userId, status: { in: ACTIVE_QUEUE_STATUSES } };
  const active = await tx.queueEntry.findMany({
    where: activeWhere,
    select: { locationId: true, queueDate: true },
  });
  const cancelled = await tx.queueEntry.updateMany({ where: activeWhere, data: { status: "CANCELLED" } });

  const history = await tx.queueEntry.findMany({ where: { userId }, select: { id: true } });
  if (history.length > 0) {
    // Provider error text can echo the phone number; message IDs can be looked up at Twilio.
    await tx.notificationLog.updateMany({
      where: { queueEntryId: { in: history.map((e) => e.id) } },
      data: { errorMessage: null, providerMessageId: null },
    });
  }

  const anonymized = await tx.queueEntry.updateMany({
    where: { userId },
    data: {
      patientName: DELETED_PATIENT_NAME,
      phoneNumber: "",
      gender: null,
      age: null,
      notes: null,
      smsConsent: false,
      // QM-152: a join's key is "join:<userId>:<key>", so it would keep the deleted account's id.
      idempotencyKey: null,
      anonymizedAt: now,
    },
  });

  // QM-172: a walk-in this account created as staff has the key "walkin:<staffId>:<key>" and no
  // userId, so the update above doesn't reach it. The walk-in stays (it is the clinic's visit); only
  // the key goes. The column's unique btree index has no text_pattern_ops, so outside the C
  // collation a LIKE prefix can't use it: a sequential scan of QueueEntry, accepted for a rare
  // operation at this size. The id is escaped: Prisma's startsWith leaves % and _ as wildcards.
  // A walk-in has no foreign key to its staff member; what orders a concurrent one against this
  // delete is its WALKIN_CREATED audit insert (actorId references User) in allocateQueueEntry.
  // Keep that insert in the walk-in's transaction, or a walk-in racing the delete keeps its key.
  // Accepted: staff calling a walk-in they issued, confirming its phone (QM-215) or turning its
  // alerts off (QM-227) while their own deletion runs take these locks in the other order (entry,
  // then the audit insert's key-share on User), so PostgreSQL may abort one of the two with a
  // deadlock error; nothing is left half-done and a retry succeeds.
  await tx.queueEntry.updateMany({
    where: { idempotencyKey: { startsWith: `walkin:${escapeLike(userId)}:` } },
    data: { idempotencyKey: null },
  });

  // The clinic owner's invite record keeps an operator's email in metadata (entityId is
  // "<locationId>:<userId>"). It isn't this user's own row, so actorId SetNull doesn't reach it.
  await tx.auditLog.updateMany({
    where: { action: "OPERATOR_INVITED", entityId: { endsWith: `:${escapeLike(userId)}` } },
    data: { metadata: Prisma.DbNull },
  });
  const account = await tx.user.findUnique({ where: { id: userId }, select: { email: true, pendingInviteAt: true } });
  // QM-112: sign-ups waiting for this address hold its holder's name, phone and date of birth.
  // Confirming a sign-up already removes the others, so this catches any left over. An invite
  // nobody accepted (its pending-invite time set) has no holder: waiting sign-ups for that address are
  // other people's, and they stay.
  if (account && account.pendingInviteAt === null) {
    await tx.pendingSignup.deleteMany({ where: { email: account.email } });
  }
  // QM-104: refused invites to this address are kept under a keyed hash of it; erase that too,
  // unless the caller is only cancelling an invite nobody accepted (see `cancelInvite`).
  if (account && !options.keepRefusedInviteTrail) {
    await tx.auditLog.updateMany({
      where: { action: INVITE_REFUSED_ACTION, entityType: INVITE_ADDRESS_ENTITY, entityId: inviteAddressHash(account.email) },
      data: { entityId: ERASED_ADDRESS },
    });
  }

  // QM-214 (ADR-008 decision 7): the account's phone verification rows lose their phone and
  // Verify's id now; the foreign key sets their userId to null with the delete below. Their keyed
  // phoneHash stays until the 48-hour sweep, so the per-phone cap survives "delete and sign up
  // again" (QM-72 accepted risk 2). Under the user row lock above, an after-response Verify send
  // can't store an id on them afterwards (its write needs a userId).
  await tx.phoneVerification.updateMany({ where: { userId }, data: { phone: null, verificationSid: null } });

  // QM-81: the founder's review note is addressed to the clinic's owner (DPDP inventory); it goes
  // with the owner's account. The review status stays: it is about the clinic, not the person.
  await tx.organization.updateMany({ where: { members: { some: { userId } } }, data: { reviewNote: null } });

  await tx.user.delete({ where: { id: userId } });

  const counts = { cancelledEntries: cancelled.count, anonymizedEntries: anonymized.count };
  // No actor (the account is gone) and no personal data: only the deleted row's ID and counts.
  await tx.auditLog.create({
    data: { actorId: null, action: "ACCOUNT_DELETED", entityType: "User", entityId: userId, metadata: counts },
  });

  const seen = new Set<string>();
  const affectedQueues = active.filter((q) => {
    const key = `${q.locationId}|${q.queueDate.toISOString()}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { ...counts, affectedQueues };
}
