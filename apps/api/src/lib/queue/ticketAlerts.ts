import { ACTIVE_QUEUE_STATUSES, normalizePhone, type TicketAlertsErrorCode } from "@qm/shared";
import type { PrismaClient, QueueStatus } from "../../../generated/prisma/client";
import { isSmsConfigured } from "../notifications/smsConfigured";

/**
 * A visitor's SMS consent on one of their own tickets (QM-75). The dispatcher reads
 * `QueueEntry.smsConsent` when it sends, so a change here takes effect for the ticket's next alert.
 * Withdrawing consent is as easy as giving it (DPDP, QM-72): turning alerts off always works on an
 * active ticket. Turning them on needs SMS configured (QM-212) and a valid, verified phone on the
 * profile (QM-223, ADR-008 decision 4): the only phone the dispatcher texts (QM-214).
 */

/** The audit action of every consent change on a ticket: the visitor's here, the desk's for a walk-in (QM-227). */
export const CONSENT_CHANGED_ACTION = "QUEUE_ALERTS_CONSENT_CHANGED";

export type TicketAlertsRefusal = { ok: false; status: 409; code: TicketAlertsErrorCode; message: string };

/** The ticket the visitor asked about. */
export type OwnTicket = { id: string; locationId: string; status: QueueStatus; smsConsent: boolean };

const refuse = (code: TicketAlertsErrorCode, message: string): TicketAlertsRefusal => ({ ok: false, status: 409, code, message });

const NOT_ACTIVE = refuse("ENTRY_NOT_ACTIVE", "This visit has ended, so its alerts can't be changed");

/**
 * The caller's own ticket, or null for an unknown id, another visitor's ticket or a walk-in: all
 * answer the same 404 after the same single query, so a visitor can't tell which ids exist (QM-150).
 */
export async function findOwnTicket(prisma: PrismaClient, entryId: string, userId: string): Promise<OwnTicket | null> {
  const entry = await prisma.queueEntry.findUnique({
    where: { id: entryId },
    select: { id: true, userId: true, locationId: true, status: true, smsConsent: true },
  });
  if (!entry || entry.userId !== userId) return null;
  return { id: entry.id, locationId: entry.locationId, status: entry.status, smsConsent: entry.smsConsent };
}

/**
 * Stores the visitor's consent on their active ticket. Idempotent: asking for what is already
 * stored changes nothing, is checked no further and writes no audit row. The write only succeeds while the ticket is
 * still active and still the caller's, so a ticket that ends meanwhile is refused, not changed.
 * The audit row names the ticket, its clinic and the new consent, never the phone number.
 */
export async function setTicketSmsConsent(
  prisma: PrismaClient,
  ticket: OwnTicket,
  userId: string,
  smsConsent: boolean,
): Promise<{ ok: true; smsConsent: boolean } | TicketAlertsRefusal> {
  if (!ACTIVE_QUEUE_STATUSES.includes(ticket.status)) return NOT_ACTIVE;
  // Already stored: nothing to check or write, whatever the value (consent kept from before QM-212 included).
  if (ticket.smsConsent === smsConsent) return { ok: true, smsConsent };

  if (smsConsent) {
    if (!isSmsConfigured()) {
      return refuse("SMS_NOT_CONFIGURED", "Text alerts aren't available yet. Keep this screen open to watch your place.");
    }
    // The dispatcher texts only the account's verified phone, read at send time (QM-214), so consent
    // given for an unverified one would show alerts on while nothing is sent. ADR-008 decision 4:
    // turning them on needs that phone verified, refused with join's code (QM-223).
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { phone: true, phoneVerifiedAt: true } });
    if (!normalizePhone(user?.phone ?? "")) {
      return refuse("PHONE_INVALID", "Add a valid phone number on the Profile tab to get text alerts.");
    }
    if (!user?.phoneVerifiedAt) {
      return refuse("PHONE_NOT_VERIFIED", "Verify your phone on the Profile tab to get text alerts.");
    }
  }

  const changed = await prisma.$transaction(async (tx) => {
    const claimed = await tx.queueEntry.updateMany({
      where: { id: ticket.id, userId, status: { in: ACTIVE_QUEUE_STATUSES }, smsConsent: !smsConsent },
      data: { smsConsent },
    });
    if (claimed.count === 0) return false;
    await tx.auditLog.create({
      data: {
        actorId: userId,
        action: CONSENT_CHANGED_ACTION,
        entityType: "QueueEntry",
        entityId: ticket.id,
        // One consent covers both text channels (dispatcher `alertChannels`), so the row names both.
        metadata: { locationId: ticket.locationId, channels: ["SMS", "WHATSAPP"], smsConsent },
      },
    });
    return true;
  });
  if (changed) return { ok: true, smsConsent };

  // Nothing was written: either the consent was already this, or the ticket ended meanwhile.
  const now = await prisma.queueEntry.findUnique({
    where: { id: ticket.id },
    select: { userId: true, status: true, smsConsent: true },
  });
  if (!now || now.userId !== userId || !ACTIVE_QUEUE_STATUSES.includes(now.status)) return NOT_ACTIVE;
  return { ok: true, smsConsent: now.smsConsent };
}
