import { createHmac } from "node:crypto";
import * as Sentry from "@sentry/nextjs";
import type { EntryType, Prisma, PrismaClient } from "../../../generated/prisma/client";
import { getJwtAccessSecret } from "../auth/jwt";
import type { NotificationKind } from "./providers";

/**
 * The guard in front of every SMS and WhatsApp alert (QM-213; QM-72's threat model). Texts cost
 * money per message and reach a number someone typed, so an alert goes out only when all of these
 * hold, checked in this order:
 *
 * 1. The ticket isn't a walk-in. Staff type a walk-in's number and nobody proves it is the
 *    visitor's, so walk-ins get no text until a desk-code confirmation ships (QM-215).
 * 2. The number is an Indian mobile (`+91` then 6 to 9 and nine more digits), as Twilio's Geo
 *    Permissions also enforce.
 * 3. No cap is reached (`textAlertCaps`): per ticket and kind ever, then per phone, per account,
 *    per organization and globally over the last 24 hours. The global cap fails closed and is
 *    reported to Sentry.
 *
 * The caps are counted from `NotificationLog`, so they survive a restart, and a send is reserved
 * before the provider is called: one transaction takes advisory locks in a fixed order (global,
 * organization, account, recipient), counts, inserts a PENDING row and commits. Only then is the
 * provider called and the row updated (`settleTextAlert`). Concurrent sends can't both pass a count.
 * The global lock alone already serializes every reservation (each is a few short queries, never a
 * provider call); the finer locks keep the order fixed should the global one ever go.
 *
 * A refusal sends nothing and writes an audit row `NOTIFICATION_SUPPRESSED` with
 * `{ channel, kind, reason }` only: never the number. No log row is written for it, and no new
 * response code: installed apps parse `NotificationErrorCodeSchema` strictly.
 */
export const NOTIFICATION_SUPPRESSED_ACTION = "NOTIFICATION_SUPPRESSED";

export type TextChannel = "SMS" | "WHATSAPP";

export type SuppressionReason =
  | "WALK_IN"
  | "DESTINATION_NOT_ALLOWED"
  | "TICKET_CAP"
  | "PHONE_CAP"
  | "ACCOUNT_CAP"
  | "ORGANIZATION_CAP"
  | "GLOBAL_CAP";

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
 * a whole number fails closed: it counts as 0, so nothing goes out until it is fixed, and the
 * server log and Sentry name the variable (never its value), so the stop isn't silent.
 */
export function textAlertCaps(env: Record<string, string | undefined> = process.env): TextAlertCaps {
  const read = ([name, fallback]: [string, number]): number => {
    const raw = env[name]?.trim();
    if (!raw) return fallback;
    if (/^\d{1,9}$/.test(raw)) return Number(raw);
    console.error(`[notifications] ${name} is not a whole number, so no text alert goes out until it is fixed`);
    Sentry.captureMessage("Text alert cap misconfigured", {
      level: "error",
      tags: { variable: name },
      fingerprint: ["text-alert-cap-misconfigured", name],
    });
    return 0;
  };
  return {
    ticket: read(CAP_ENV.ticket),
    phone: read(CAP_ENV.phone),
    account: read(CAP_ENV.account),
    organization: read(CAP_ENV.organization),
    global: read(CAP_ENV.global),
  };
}

/**
 * HMAC-SHA-256 of a destination number (E.164) in hex, with a key derived from JWT_SECRET for this
 * one purpose (the QM-104 pattern, `inviteAddressHash`). It lets the per-phone cap count across
 * accounts and survive an account's deletion without storing the number. Rotating JWT_SECRET
 * resets the per-phone counts for a day (accepted in QM-72).
 */
export function recipientHash(phoneNumber: string): string {
  const key = createHmac("sha256", getJwtAccessSecret()).update("qm:notifications:recipient:v1").digest();
  return createHmac("sha256", key).update(phoneNumber).digest("hex");
}

export interface TextAlertRequest {
  queueEntryId: string;
  kind: NotificationKind;
  channel: TextChannel;
  phoneNumber: string;
  /** The ticket's account; null for a walk-in or a deleted account. */
  userId: string | null;
  organizationId: string;
  entryType: EntryType;
}

export type TextAlertReservation = { ok: true; logId: string } | { ok: false; reason: SuppressionReason };

const DAY_MS = 24 * 60 * 60 * 1000;
/** How long a recipient hash is kept: the caps look back 24 hours; QM-72 accepted up to 48. */
export const RECIPIENT_HASH_RETENTION_MS = 2 * DAY_MS;

/** Failures that never reached the provider: nothing was sent or billed, so they don't count. */
const NOT_REACHED = ["SMS_PROVIDER_NOT_CONFIGURED", "WHATSAPP_PROVIDER_NOT_CONFIGURED"];

/** Text-alert rows that count: reserved, sent, or failed after the provider was called. */
const COUNTED: Prisma.NotificationLogWhereInput = {
  channel: { in: ["SMS", "WHATSAPP"] },
  OR: [
    { status: { in: ["PENDING", "SENT"] } },
    { status: "FAILED", errorMessage: null },
    { status: "FAILED", errorMessage: { notIn: NOT_REACHED } },
  ],
};

type Tx = Prisma.TransactionClient;

/**
 * A transaction-scoped advisory lock in this module's own namespace: the two-key form with 213,
 * apart from the queue's locks (`lib/queue/locks.ts`). Taken only here, only in the order of
 * `reserveTextAlert`, and nothing taken here waits on a queue lock, so these can't deadlock.
 */
async function lockTextAlerts(tx: Tx, key: string): Promise<void> {
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(213, hashtext(${`text-alert:${key}`}))`;
}

async function capReached(tx: Tx, req: TextAlertRequest, hash: string, caps: TextAlertCaps): Promise<SuppressionReason | null> {
  const since = { gte: new Date(Date.now() - DAY_MS) };
  const count = (where: Prisma.NotificationLogWhereInput) => tx.notificationLog.count({ where: { AND: [COUNTED, where] } });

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
    req.entryType === "WALK_IN" ? "WALK_IN" : isAllowedTextDestination(req.phoneNumber) ? null : "DESTINATION_NOT_ALLOWED";
  if (early) return suppress(prisma, req, early);

  const caps = textAlertCaps();
  const hash = recipientHash(req.phoneNumber);
  const outcome = await prisma.$transaction(
    async (tx): Promise<TextAlertReservation> => {
      await lockTextAlerts(tx, "global");
      await lockTextAlerts(tx, `organization:${req.organizationId}`);
      if (req.userId) await lockTextAlerts(tx, `account:${req.userId}`);
      await lockTextAlerts(tx, `recipient:${hash}`);

      const reason = await capReached(tx, req, hash, caps);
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
  await prisma.auditLog.create({
    data: {
      actorId: null,
      action: NOTIFICATION_SUPPRESSED_ACTION,
      entityType: "QueueEntry",
      entityId: req.queueEntryId,
      metadata: { channel: req.channel, kind: req.kind, reason },
    },
  });
  if (reason === "GLOBAL_CAP") {
    // Fixed fields only: no number, account or ticket.
    console.error(`[notifications] global text alert budget reached; ${req.channel} ${req.kind} not sent`);
    Sentry.captureMessage("Text alert global budget reached", {
      level: "error",
      tags: { channel: req.channel, kind: req.kind },
      fingerprint: ["text-alert-global-cap"],
    });
  }
  return { ok: false, reason };
}

/**
 * Clears recipient hashes older than 48 hours (QM-72: kept that long for fraud prevention, also
 * after the account is deleted). Run after alert dispatches (`after-response.ts`); one indexed
 * update that is a no-op when nothing is due.
 */
export async function sweepRecipientHashes(prisma: PrismaClient, now: Date = new Date()): Promise<number> {
  const swept = await prisma.notificationLog.updateMany({
    where: { recipientHash: { not: null }, createdAt: { lt: new Date(now.getTime() - RECIPIENT_HASH_RETENTION_MS) } },
    data: { recipientHash: null },
  });
  return swept.count;
}
