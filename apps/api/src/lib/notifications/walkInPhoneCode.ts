import type { Prisma, PrismaClient } from "../../../generated/prisma/client";
import { WAITING_QUEUE_STATUSES } from "@qm/shared";
import { isOrganizationVisibleToVisitors } from "@/lib/locations/visibility";
import { getLocationQueueDate } from "@/lib/queue/date";
import { CONSENT_CHANGED_ACTION } from "@/lib/queue/ticketAlerts";
import {
  closeOpenVerifications,
  closeVerified,
  countCheck,
  findOpenVerification,
  lockOtp,
  otpCaps,
  recordStart,
  RESEND_COOLDOWN_MS,
  secondsUntil,
  type CountedCheck,
  type StartOwner,
} from "./phoneVerifyCaps";
import { CAP_WINDOW_MS, recipientHash, reportBudgetSpent } from "./sendCaps";
import { isAllowedTextDestination } from "./textAlertGuard";
import type { PhoneVerifyProvider } from "./verifyProvider";

/**
 * The walk-in desk code (QM-215, ADR-008, purpose WALK_IN; QM-72's threat model, case 3). Staff type
 * a walk-in's phone and nobody has proved it is the visitor's, so before any text the desk sends it a
 * code, the visitor reads it out, and staff enter it. Success sets `QueueEntry.phoneVerifiedAt` on
 * that ticket, and nothing else: no account, no other ticket, no list of confirmed phones.
 *
 * It is the account flow of `phoneVerifyCaps.ts` with the ticket in the account's place: the same
 * ledger, lock namespace, provider, after-response send, counting and answers. The phone comes from
 * the ticket, never from the request. The callers check that staff work at the ticket's location.
 *
 * Every transaction locks the `QueueEntry` row first, then the `otp:` keys in CAP_LOCK_ORDER (global,
 * organization, phone); the row lock serializes one ticket's starts and checks. Nothing that holds an
 * `otp:` key ever waits for a queue lock. The audit rows then take a key-share lock on the staff
 * member's `User` row, which an account start locks before its `otp:` keys; only visitors (`USER`)
 * start account codes and only staff start these, so one account never does both. Accepted: staff
 * confirming a walk-in they issued while their own account is being deleted can deadlock with it, as
 * calling one can (`deleteAccount.ts`); PostgreSQL aborts one of the two and a retry succeeds.
 *
 * Caps, from committed rows: the desk's own limits (3 starts per ticket ever, a minute apart, and 50
 * a day per organization, `OTP_CAP_DESK_ORGANIZATION_DAY`) answer 429 and count every row; the
 * per-phone and global caps, shared with accounts, answer like a sent code (a SUPPRESSED row), so
 * staff can't learn that a number is being verified elsewhere.
 *
 * Accepted residual risks (QM-72, ADR-008): a code proves the read-back, not the visitor's identity
 * (QM-72 risk 6); staff can send a stranger up to the per-phone cap's 5 codes a day, each saying to
 * ignore it (ADR risk 1); Verify may share one pending verification between two starts to one number,
 * so a code used for one ticket may have to be asked for again for another; and a staff member who
 * started an account verification for the same number from a visitor account of their own could enter
 * the code read out here there instead. That account would then text the visitor's phone, within the
 * per-phone alert cap; it gives no sign-in.
 */

/** Starts one ticket may make, ever. Its rows outlive its queue day (the sweep keeps them 48 hours). */
export const STARTS_PER_TICKET = 3;
export const CODE_REQUESTED_ACTION = "WALK_IN_CODE_REQUESTED";
export const PHONE_CONFIRMED_ACTION = "WALK_IN_PHONE_CONFIRMED";

type Tx = Prisma.TransactionClient;

/** Why a ticket can't have a code now. */
export type TicketRefusal =
  | "ENTRY_NOT_FOUND"
  | "ENTRY_NOT_ACTIVE"
  | "PHONE_ALREADY_CONFIRMED"
  | "WALK_IN_ALERTS_OFF"
  | "CLINIC_NOT_APPROVED";

interface CodeTicket {
  phoneNumber: string;
  owner: StartOwner & { purpose: "WALK_IN" };
}

/**
 * Locks the ticket's row, then says whether it may have a code: a walk-in still waiting today, whose
 * visitor agreed to alerts on an Indian mobile, not confirmed yet, at a clinic visitors can see
 * (QM-81: a clinic under review sends nothing, so a new sign-up can't text strangers codes).
 */
async function lockTicket(tx: Tx, entryId: string, now: Date): Promise<{ refused: TicketRefusal } | CodeTicket> {
  await tx.$queryRaw`SELECT id FROM "QueueEntry" WHERE id = ${entryId} FOR UPDATE`;
  const entry = await tx.queueEntry.findUnique({
    where: { id: entryId },
    select: {
      entryType: true,
      status: true,
      queueDate: true,
      smsConsent: true,
      phoneNumber: true,
      phoneVerifiedAt: true,
      location: {
        select: { timezone: true, organizationId: true, organization: { select: { deletedAt: true, reviewStatus: true } } },
      },
    },
  });
  if (!entry || entry.entryType !== "WALK_IN") return { refused: "ENTRY_NOT_FOUND" };
  const today = getLocationQueueDate(entry.location.timezone, now);
  if (!WAITING_QUEUE_STATUSES.includes(entry.status) || entry.queueDate.getTime() !== today.getTime()) {
    return { refused: "ENTRY_NOT_ACTIVE" };
  }
  if (entry.phoneVerifiedAt) return { refused: "PHONE_ALREADY_CONFIRMED" };
  if (!entry.smsConsent || !isAllowedTextDestination(entry.phoneNumber)) return { refused: "WALK_IN_ALERTS_OFF" };
  if (!isOrganizationVisibleToVisitors(entry.location.organization)) return { refused: "CLINIC_NOT_APPROVED" };
  return {
    phoneNumber: entry.phoneNumber,
    owner: { purpose: "WALK_IN", queueEntryId: entryId, organizationId: entry.location.organizationId },
  };
}

export type DeskLimit =
  | { limit: "COOLDOWN" | "ORGANIZATION"; retryAfterSeconds: number }
  /** Waiting doesn't free a ticket's starts. */
  | { limit: "TICKET" };

export type WalkInStartOutcome =
  | { kind: "REFUSED"; code: TicketRefusal }
  | ({ kind: "RATE_LIMITED" } & DeskLimit)
  | { kind: "SUPPRESSED" }
  | { kind: "RESERVED"; verificationId: string };

/**
 * A desk start, in one transaction: the ticket, the desk's own limits (429), then the caps shared
 * with accounts (a SUPPRESSED row), else a RESERVED row, which `sendReservedVerification` sends after
 * the response. Audited with the staff member who asked, never the phone.
 */
export async function reserveWalkInCode(
  prisma: PrismaClient,
  entryId: string,
  actorId: string,
  now: Date = new Date(),
): Promise<WalkInStartOutcome> {
  const caps = otpCaps();
  const outcome = await prisma.$transaction(
    async (tx) => {
      const ticket = await lockTicket(tx, entryId, now);
      if ("refused" in ticket) return { kind: "REFUSED", code: ticket.refused } as const;
      const { phoneNumber, owner } = ticket;
      const phoneHash = recipientHash(phoneNumber);
      // CAP_LOCK_ORDER: global, organization, (account: none), recipient.
      await lockOtp(tx, "global");
      await lockOtp(tx, `org:${owner.organizationId}`);
      await lockOtp(tx, `phone:${phoneHash}`);

      const limited = await deskLimit(tx, owner, caps.deskOrganizationDay, now);
      if (limited) return { kind: "RATE_LIMITED", ...limited } as const;

      const started = await recordStart(tx, owner, phoneNumber, phoneHash, caps, now);
      await tx.auditLog.create({
        data: { actorId, action: CODE_REQUESTED_ACTION, entityType: "QueueEntry", entityId: entryId },
      });
      return started;
    },
    { maxWait: 10_000, timeout: 15_000 },
  );
  if (outcome.kind === "SUPPRESSED" && outcome.reason === "GLOBAL_CAP") reportBudgetSpent("otp", { purpose: "WALK_IN" });
  return outcome;
}

/** The desk's own limits, counting every row whatever became of it, so they reveal no shared cap. */
async function deskLimit(tx: Tx, owner: CodeTicket["owner"], organizationDay: number, now: Date): Promise<DeskLimit | null> {
  const ofTicket = await tx.phoneVerification.findMany({
    where: { purpose: "WALK_IN", queueEntryId: owner.queueEntryId },
    select: { createdAt: true },
    orderBy: { createdAt: "desc" },
  });
  if (ofTicket.length >= STARTS_PER_TICKET) return { limit: "TICKET" };
  const newest = ofTicket[0];
  if (newest && now.getTime() - newest.createdAt.getTime() < RESEND_COOLDOWN_MS) {
    return { limit: "COOLDOWN", retryAfterSeconds: secondsUntil(newest.createdAt.getTime() + RESEND_COOLDOWN_MS, now) };
  }
  const ofOrganization = await tx.phoneVerification.findMany({
    where: {
      purpose: "WALK_IN",
      organizationId: owner.organizationId,
      createdAt: { gte: new Date(now.getTime() - CAP_WINDOW_MS) },
    },
    select: { createdAt: true },
    orderBy: { createdAt: "desc" },
    take: organizationDay,
  });
  if (ofOrganization.length < organizationDay) return null;
  // The cap-th newest row must age out before another start fits.
  const frees = (ofOrganization.at(-1)?.createdAt.getTime() ?? now.getTime()) + CAP_WINDOW_MS;
  return { limit: "ORGANIZATION", retryAfterSeconds: secondsUntil(frees, now) };
}

export type WalkInCheckOutcome =
  | { kind: "REFUSED"; code: TicketRefusal }
  | { kind: "INCORRECT" }
  | { kind: "EXPIRED" }
  | { kind: "UNAVAILABLE" }
  | { kind: "CONFIRMED" };

/**
 * A desk check: counts it on the ticket's newest row and commits, asks Verify, then confirms the
 * ticket in a second transaction only if that row is still its newest and open, and the ticket may
 * still have a code. A ticket allows 3 starts of 5 checks each, so 15 checks ever.
 */
export async function checkWalkInCode(
  prisma: PrismaClient,
  entryId: string,
  actorId: string,
  code: string,
  provider: PhoneVerifyProvider,
  now: Date = new Date(),
): Promise<WalkInCheckOutcome> {
  const counted = await prisma.$transaction(async (tx): Promise<CountedCheck | { kind: "REFUSED"; code: TicketRefusal }> => {
    const ticket = await lockTicket(tx, entryId, now);
    if ("refused" in ticket) return { kind: "REFUSED", code: ticket.refused };
    return countCheck(tx, ticket.owner, now);
  });
  if (counted.kind !== "ASK_VERIFY") return counted;

  // No lock is held while Verify answers.
  const verdict = await provider.check(counted.verificationSid, code);
  if (verdict === "UNAVAILABLE") return { kind: "UNAVAILABLE" };
  if (verdict !== "APPROVED") return { kind: "INCORRECT" };

  return prisma.$transaction(async (tx): Promise<WalkInCheckOutcome> => {
    const confirmedAt = new Date();
    const ticket = await lockTicket(tx, entryId, confirmedAt);
    if ("refused" in ticket) return { kind: "REFUSED", code: ticket.refused };
    const open = await findOpenVerification(tx, ticket.owner, counted.verificationId, confirmedAt);
    // The code proved the number it was sent to; the ticket must still hold that number.
    if (!open || open.phone !== ticket.phoneNumber) return { kind: "EXPIRED" };

    await tx.queueEntry.update({ where: { id: entryId }, data: { phoneVerifiedAt: confirmedAt } });
    await closeVerified(tx, open.id, confirmedAt);
    await tx.auditLog.create({
      data: { actorId, action: PHONE_CONFIRMED_ACTION, entityType: "QueueEntry", entityId: entryId },
    });
    return { kind: "CONFIRMED" };
  });
}

/**
 * Turns a walk-in's alerts off (QM-227): its consent and confirmation go and its open code closes,
 * in one transaction under the ticket's row lock. So a start or check on the same ticket runs before
 * it, and is undone, or after it, and is refused `WALK_IN_ALERTS_OFF`; a text being prepared is
 * stopped by the reservation, which re-reads the consent (`textAlertGuard.ts`). Nothing turns this
 * ticket's alerts on again: only issuing a walk-in stores consent. False when they were off already.
 */
export async function turnOffWalkInAlerts(
  prisma: PrismaClient,
  ticket: { id: string; locationId: string },
  actorId: string,
): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const changed = await tx.queueEntry.updateMany({
      where: { id: ticket.id, entryType: "WALK_IN", smsConsent: true },
      data: { smsConsent: false, phoneVerifiedAt: null },
    });
    if (changed.count === 0) return false;
    await closeOpenVerifications(tx, { purpose: "WALK_IN", queueEntryId: ticket.id }, new Date());
    await tx.auditLog.create({
      data: {
        actorId,
        action: CONSENT_CHANGED_ACTION,
        entityType: "QueueEntry",
        entityId: ticket.id,
        // Never the phone (PII).
        metadata: { locationId: ticket.locationId, channels: ["SMS", "WHATSAPP"], smsConsent: false },
      },
    });
    return true;
  });
}

/** The ticket a desk-code route acts on: a walk-in only, so an online ticket answers like an unknown one. */
export function findWalkIn(prisma: PrismaClient, entryId: string): Promise<{ id: string; locationId: string } | null> {
  return prisma.queueEntry.findFirst({ where: { id: entryId, entryType: "WALK_IN" }, select: { id: true, locationId: true } });
}
