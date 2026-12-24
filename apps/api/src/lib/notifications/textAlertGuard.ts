import type { EntryType, Prisma, PrismaClient } from "../../../generated/prisma/client";
import type { NotificationKind } from "./providers";
import {
  CAP_WINDOW_MS,
  lockCapKey,
  PROVIDER_NOT_REACHED_CODES,
  readCapEnv,
  RECIPIENT_HASH_RETENTION_MS,
  recipientHash,
  reportBudgetSpent,
} from "./sendCaps";

/**
 * The guard in front of every SMS and WhatsApp alert (QM-213; QM-72's threat model). Texts cost
 * money per message and reach a number someone typed, so an alert goes out only when all of these
 * hold, checked in this order:
 *
 * 1. The ticket isn't a walk-in, unless its visitor confirmed the phone with a desk code (QM-215):
 *    staff type a walk-in's number, and until then nobody has proved it is the visitor's.
 * 2. The number is an Indian mobile (`+91` then 6 to 9 and nine more digits), as Twilio's Geo
 *    Permissions also enforce.
 * 3. The ticket still holds its visitor's consent, re-read in the reservation (QM-227): the visitor,
 *    or the desk for a walk-in, may have turned alerts off since the dispatcher read the ticket.
 * 4. No cap is reached (`textAlertCaps`): per ticket and kind ever, then per phone, per account,
 *    per organization and globally over the last 24 hours. The global cap fails closed and is
 *    reported to Sentry.
 *
 * The caps are counted from `NotificationLog`, so they survive a restart, and a send is reserved
 * before the provider is called: one transaction takes advisory locks in `CAP_LOCK_ORDER` (global,
 * organization, account, recipient), counts, inserts a PENDING row and commits. Only then is the
 * provider called and the row updated (`settleTextAlert`). Concurrent sends can't both pass a count.
 * The global lock alone already serializes every reservation (each is a few short queries, never a
 * provider call); the finer locks keep the order fixed should the global one ever go.
 *
 * The lock helper, the keyed hash, the counting rule, the env parser, the budget report and the
 * sweep throttle live in `sendCaps.ts`, shared with QM-214's phone-verification ledger (ADR-008).
 *
 * A refusal sends nothing and writes an audit row `NOTIFICATION_SUPPRESSED` with
 * `{ channel, kind, reason }` only: never the number. No log row is written for it, and no new
 * response code: installed apps parse `NotificationErrorCodeSchema` strictly.
 */
export const NOTIFICATION_SUPPRESSED_ACTION = "NOTIFICATION_SUPPRESSED";

export type TextChannel = "SMS" | "WHATSAPP";

export type SuppressionReason =
  // A walk-in whose phone no desk code confirmed (QM-215).
  | "WALK_IN"
  | "DESTINATION_NOT_ALLOWED"
  // Alerts were turned off while this one was being prepared (QM-227).
  | "CONSENT_WITHDRAWN"
  | "TICKET_CAP"
  | "PHONE_CAP"
  | "ACCOUNT_CAP"
  | "ORGANIZATION_CAP"
  | "GLOBAL_CAP"
  // QM-214 (ADR-008 decision 4): an online ticket's account has no verified phone to text.
  | "PHONE_NOT_VERIFIED";

/** An Indian mobile number in E.164: the only destination a text alert may have. */
export const INDIAN_MOBILE = /^\+91[6-9]\d{9}$/;

export function isAllowedTextDestination(phoneNumber: string): boolean {
  return INDIAN_MOBILE.test(phoneNumber);
}

/**
 * The one text channel every alert uses: SMS, unless `TEXT_ALERT_CHANNEL` is `WHATSAPP`. An alert
 * never goes out on both, and never falls back from one to the other. WhatsApp waits for approved
 * Meta templates (QM-129) and shares the SMS consent.
 */
export function textAlertChannel(env: Record<string, string | undefined> = process.env): TextChannel {
  return env.TEXT_ALERT_CHANNEL?.trim().toUpperCase() === "WHATSAPP" ? "WHATSAPP" : "SMS";
}

export interface TextAlertCaps {
  /** Alerts of one kind (APPROACHING, CALLED) on one ticket, ever. */
  ticket: number;
  /** To one number in 24 hours, whichever accounts or tickets it is on. */
  phone: number;
  /** For one account's tickets in 24 hours. */
  account: number;
  /** For one organization's tickets in 24 hours. */
  organization: number;
  /** All text alerts in 24 hours. */
  global: number;
}

const CAP_ENV: Record<keyof TextAlertCaps, [name: string, fallback: number]> = {
  ticket: ["TEXT_ALERT_CAP_TICKET", 1],
  phone: ["TEXT_ALERT_CAP_PHONE_DAY", 6],
  account: ["TEXT_ALERT_CAP_ACCOUNT_DAY", 6],
  organization: ["TEXT_ALERT_CAP_ORGANIZATION_DAY", 300],
  global: ["TEXT_ALERT_CAP_GLOBAL_DAY", 1000],
};

/**
 * The caps, from env with the defaults above when a variable is unset or empty. A value that isn't
 * a whole number fails closed as 0 (`readCapEnv`), named in the server log and Sentry.
 */
export function textAlertCaps(env: Record<string, string | undefined> = process.env): TextAlertCaps {
  const read = ([name, fallback]: [string, number]) => readCapEnv(env, name, fallback);
  return {
    ticket: read(CAP_ENV.ticket),
    phone: read(CAP_ENV.phone),
    account: read(CAP_ENV.account),
    organization: read(CAP_ENV.organization),
    global: read(CAP_ENV.global),
  };
}

export { recipientHash };

export interface TextAlertRequest {
  queueEntryId: string;
  kind: NotificationKind;
  channel: TextChannel;
  phoneNumber: string;
  /** The ticket's account; null for a walk-in or a deleted account. */
  userId: string | null;
  organizationId: string;
  entryType: EntryType;
  /** A walk-in's desk code confirmed this ticket's phone (QM-215). Without it a walk-in is refused. */
  phoneConfirmed: boolean;
}

export type TextAlertReservation = { ok: true; logId: string } | { ok: false; reason: SuppressionReason };

/** Text-alert rows that count (`sendCaps.ts`'s rule): reserved, sent, or failed after reaching the provider. */
export const COUNTED_TEXT_ALERTS: Prisma.NotificationLogWhereInput = {
  channel: { in: ["SMS", "WHATSAPP"] },
  OR: [
    { status: { in: ["PENDING", "SENT"] } },
    { status: "FAILED", errorMessage: null },
    { status: "FAILED", errorMessage: { notIn: [...PROVIDER_NOT_REACHED_CODES] } },
  ],
};

type Tx = Prisma.TransactionClient;

/** This ledger's lock keys, in the `text-alert:` namespace (`lockCapKey`; ADR-008's ledger uses `otp:`). */
const lockTextAlerts = (tx: Tx, key: string) => lockCapKey(tx, `text-alert:${key}`);

/**
 * Whether the ticket holds consent now. The share lock makes this reservation and a withdrawal take
 * turns: one being saved is waited for and seen, and one that comes later waits for this commit. The
 * transactions that change a ticket never wait for a `text-alert:` lock, so this can't deadlock.
 * Accepted: a slow change to this ticket holds up other texts meanwhile; past the transaction's
 * timeout this one throws and isn't sent.
 */
async function hasConsent(tx: Tx, queueEntryId: string): Promise<boolean> {
  const [ticket] = await tx.$queryRaw<Array<{ smsConsent: boolean }>>`
    SELECT "smsConsent" FROM "QueueEntry" WHERE id = ${queueEntryId} FOR SHARE`;
  return ticket?.smsConsent === true;
}

async function capReached(tx: Tx, req: TextAlertRequest, hash: string, caps: TextAlertCaps): Promise<SuppressionReason | null> {
  const since = { gte: new Date(Date.now() - CAP_WINDOW_MS) };
  const count = (where: Prisma.NotificationLogWhereInput) =>
    tx.notificationLog.count({ where: { AND: [COUNTED_TEXT_ALERTS, where] } });

  if ((await count({ queueEntryId: req.queueEntryId, kind: req.kind })) >= caps.ticket) return "TICKET_CAP";
  if ((await count({ recipientHash: hash, createdAt: since })) >= caps.phone) return "PHONE_CAP";
  if (req.userId && (await count({ queueEntry: { userId: req.userId }, createdAt: since })) >= caps.account) {
    return "ACCOUNT_CAP";
  }
  if ((await count({ queueEntry: { location: { organizationId: req.organizationId } }, createdAt: since })) >= caps.organization) {
    return "ORGANIZATION_CAP";
  }
  if ((await count({ createdAt: since })) >= caps.global) return "GLOBAL_CAP";
  return null;
}

/**
 * Reserves one text alert, or refuses it (see the module comment). On `ok`, the caller calls the
 * provider and then `settleTextAlert` with the result. On a refusal the audit row is already
 * written. A database error throws, and nothing is sent: the guard fails closed.
 */
export async function reserveTextAlert(prisma: PrismaClient, req: TextAlertRequest): Promise<TextAlertReservation> {
  const early: SuppressionReason | null =
    req.entryType === "WALK_IN" && !req.phoneConfirmed ? "WALK_IN" : isAllowedTextDestination(req.phoneNumber) ? null : "DESTINATION_NOT_ALLOWED";
  if (early) return suppress(prisma, req, early);

  const caps = textAlertCaps();
  const hash = recipientHash(req.phoneNumber);
  const outcome = await prisma.$transaction(
    async (tx): Promise<TextAlertReservation> => {
      // CAP_LOCK_ORDER: global, organization, account, recipient.
      await lockTextAlerts(tx, "global");
      await lockTextAlerts(tx, `organization:${req.organizationId}`);
      if (req.userId) await lockTextAlerts(tx, `account:${req.userId}`);
      await lockTextAlerts(tx, `recipient:${hash}`);

      const reason = (await hasConsent(tx, req.queueEntryId)) ? await capReached(tx, req, hash, caps) : "CONSENT_WITHDRAWN";
      if (reason) return { ok: false, reason };
      const row = await tx.notificationLog.create({
        data: { queueEntryId: req.queueEntryId, kind: req.kind, channel: req.channel, status: "PENDING", recipientHash: hash },
        select: { id: true },
      });
      return { ok: true, logId: row.id };
    },
    // Reservations queue on the global lock; a burst (one dispatch alerts up to threshold + 1
    // tickets) must wait its turn rather than time out.
    { maxWait: 10_000, timeout: 15_000 },
  );
  return outcome.ok ? outcome : suppress(prisma, req, outcome.reason);
}

/** A reserved text alert's outcome, written over its PENDING row once the provider has answered. */
export interface TextAlertOutcome {
  status: "SENT" | "FAILED";
  providerMessageId: string | null;
  errorMessage: string | null;
}

export async function settleTextAlert(prisma: PrismaClient, logId: string, outcome: TextAlertOutcome): Promise<{ id: string }> {
  return prisma.notificationLog.update({ where: { id: logId }, data: outcome, select: { id: true } });
}

async function suppress(prisma: PrismaClient, req: TextAlertRequest, reason: SuppressionReason): Promise<TextAlertReservation> {
  await recordTextAlertSuppressed(prisma, req, reason);
  // Fixed fields only: no number, account or ticket. Once per process per day.
  if (reason === "GLOBAL_CAP") reportBudgetSpent("text-alert", { channel: req.channel, kind: req.kind });
  return { ok: false, reason };
}

/**
 * The record of a refused text alert: the audit row `NOTIFICATION_SUPPRESSED` with
 * `{ channel, kind, reason }`, never the number. The dispatcher also writes it itself for a ticket it
 * has no destination to text (QM-214: an unverified account phone, an unconfirmed walk-in), before any reservation.
 */
export async function recordTextAlertSuppressed(
  prisma: PrismaClient,
  req: Pick<TextAlertRequest, "queueEntryId" | "channel" | "kind">,
  reason: SuppressionReason,
): Promise<void> {
  await prisma.auditLog.create({
    data: {
      actorId: null,
      action: NOTIFICATION_SUPPRESSED_ACTION,
      entityType: "QueueEntry",
      entityId: req.queueEntryId,
      metadata: { channel: req.channel, kind: req.kind, reason },
    },
  });
}

/**
 * Clears recipient hashes older than 48 hours (QM-72: kept that long for fraud prevention, also
 * after the account is deleted). One update through the `(recipientHash, createdAt)` index, whose
 * `IS NOT NULL` condition reaches only rows still holding a hash.
 */
export async function sweepRecipientHashes(prisma: PrismaClient, now: Date = new Date()): Promise<number> {
  const swept = await prisma.notificationLog.updateMany({
    where: { recipientHash: { not: null }, createdAt: { lt: new Date(now.getTime() - RECIPIENT_HASH_RETENTION_MS) } },
    data: { recipientHash: null },
  });
  return swept.count;
}
