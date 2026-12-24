import * as Sentry from "@sentry/nextjs";
import type { EntryType, NotificationChannel, PrismaClient } from "../../../generated/prisma/client";
import { isOrganizationVisibleToVisitors, VISITOR_VISIBLE_LOCATION } from "@/lib/locations/visibility";
import { publishQueueUpdate } from "@/lib/queue/events";
import { ACTIVE_QUEUE_STATUSES } from "@qm/shared";
import { thrownErrorCode, thrownErrorFacts, toNotificationErrorCode, type ThrownErrorFacts } from "./errorCodes";
import {
  defaultNotificationProviders,
  type NotificationKind,
  type NotificationProviders,
  type ProviderDeliveryResult,
} from "./providers";
import {
  isAllowedTextDestination,
  recordTextAlertSuppressed,
  reserveTextAlert,
  settleTextAlert,
  textAlertChannel,
  type SuppressionReason,
  type TextAlertOutcome,
  type TextAlertRequest,
  type TextChannel,
} from "./textAlertGuard";

export interface DispatchSummary {
  notifiedCount: number;
  entryIds: string[];
}

/**
 * Evaluates active entries for `(locationId, queueDate)` and notifies any `WAITING`
 * entries whose `positionAhead <= location.notifyThreshold`.
 * Uses an atomic `updateMany` claim (`status: "WAITING", notifiedAt: null`)
 * to prevent duplicate notifications across concurrent workers.
 */
export async function dispatchTurnApproachingNotifications(
  prisma: PrismaClient,
  locationId: string,
  queueDate: Date,
  providers: NotificationProviders = defaultNotificationProviders,
): Promise<DispatchSummary> {
  // QM-81: a clinic visitors can't see sends no alerts and logs none; its tickets stay WAITING.
  // QM-129: SMS and WhatsApp carry fixed copy with only the token and the count ahead, never a
  // typed name; push drops the patient's name and shows the location cleaned and capped
  // (`buildPushNotification`). The location's name is read here, at send time, for push only.
  const location = await prisma.serviceLocation.findFirst({
    where: { id: locationId, ...VISITOR_VISIBLE_LOCATION },
    select: { id: true, name: true, notifyThreshold: true, organizationId: true },
  });

  if (!location) {
    return { notifiedCount: 0, entryIds: [] };
  }

  const activeEntries = await prisma.queueEntry.findMany({
    where: {
      locationId,
      queueDate,
      status: { in: ACTIVE_QUEUE_STATUSES },
    },
    select: {
      id: true,
      userId: true,
      phoneNumber: true,
      smsConsent: true,
      tokenNumber: true,
      entryType: true,
      phoneVerifiedAt: true,
      status: true,
      notifiedAt: true,
      user: { select: ACCOUNT_PHONE_SELECT },
    },
    orderBy: { tokenNumber: "asc" },
    take: 200,
  });

  const notifiedIds: string[] = [];
  const deliveries: Array<() => Promise<void>> = [];

  try {
    for (let i = 0; i < activeEntries.length; i++) {
      const entry = activeEntries[i]!;
      const positionAhead = i;

      if (
        entry.status !== "WAITING" ||
        entry.notifiedAt !== null ||
        positionAhead > location.notifyThreshold
      ) {
        continue;
      }

      const claimed = await prisma.queueEntry.updateMany({
        where: {
          id: entry.id,
          status: "WAITING",
          notifiedAt: null,
        },
        data: {
          status: "NOTIFIED",
          notifiedAt: new Date(),
        },
      });

      if (claimed.count === 0) {
        continue;
      }

      notifiedIds.push(entry.id);

      const alert: AlertFacts = { kind: "APPROACHING", queueEntryId: entry.id, tokenNumber: entry.tokenNumber, positionAhead };
      const channels = alertChannels({ ...entry, organizationId: location.organizationId }, alert, location.name, providers);

      deliveries.push(async () => {
        const tried = await deliverAll(prisma, alert, channels);
        await prisma.auditLog.create({
          data: {
            actorId: null,
            action: "QUEUE_NOTIFIED",
            entityType: "QueueEntry",
            entityId: entry.id,
            metadata: {
              locationId,
              positionAhead,
              channels: tried,
            },
          },
        });
      });
    }
  } finally {
    // Also runs when a claim fails part-way: entries already marked NOTIFIED still get their alerts.
    // The claims above already show as NOTIFIED, so tell live views before the slow part.
    if (notifiedIds.length > 0) {
      publishQueueUpdate(locationId, "status");
    }

    // QM-70: every channel of every claimed entry goes out at once. Each provider call can take up
    // to its 5s timeout, so sending them one after another added up to 15s per patient.
    await settleAll(deliveries.map((deliver) => deliver()));
  }

  return {
    notifiedCount: notifiedIds.length,
    entryIds: notifiedIds,
  };
}

/**
 * The "turn is near" text a walk-in missed (QM-215). A walk-in issued near the front is claimed as
 * NOTIFIED by its own admission, before the desk can confirm its phone, and the claim happens once:
 * without this, its visitor would confirm and still never hear that their turn is near. So a
 * confirmation sends it to a ticket already NOTIFIED, with its place in line now. A ticket still
 * WAITING gets it from its later claim above. If the claim's own read already saw the confirmation,
 * both may try; the guard's cap of one APPROACHING text per ticket lets one through. Accepted: a claim
 * that read the ticket before the confirmation and marks it only after this ran sends neither; the
 * visitor still gets the "called" text.
 */
export async function dispatchMissedApproachingText(
  prisma: PrismaClient,
  queueEntryId: string,
  providers: NotificationProviders = defaultNotificationProviders,
): Promise<void> {
  const entry = await prisma.queueEntry.findUnique({
    where: { id: queueEntryId },
    select: {
      id: true,
      userId: true,
      phoneNumber: true,
      smsConsent: true,
      tokenNumber: true,
      entryType: true,
      phoneVerifiedAt: true,
      status: true,
      locationId: true,
      queueDate: true,
      user: { select: ACCOUNT_PHONE_SELECT },
      location: {
        select: { name: true, organizationId: true, organization: { select: { deletedAt: true, reviewStatus: true } } },
      },
    },
  });
  if (!entry || entry.entryType !== "WALK_IN" || entry.status !== "NOTIFIED" || !entry.phoneVerifiedAt) return;
  if (!isOrganizationVisibleToVisitors(entry.location.organization)) return;

  const positionAhead = await prisma.queueEntry.count({
    where: {
      locationId: entry.locationId,
      queueDate: entry.queueDate,
      status: { in: ACTIVE_QUEUE_STATUSES },
      tokenNumber: { lt: entry.tokenNumber },
    },
  });
  const alert: AlertFacts = { kind: "APPROACHING", queueEntryId: entry.id, tokenNumber: entry.tokenNumber, positionAhead };
  const channels = alertChannels({ ...entry, organizationId: entry.location.organizationId }, alert, entry.location.name, providers);
  const tried = await deliverAll(prisma, alert, channels);
  if (tried.length === 0) return;
  await prisma.auditLog.create({
    data: {
      actorId: null,
      action: "QUEUE_NOTIFIED",
      entityType: "QueueEntry",
      entityId: entry.id,
      metadata: { locationId: entry.locationId, positionAhead, channels: tried },
    },
  });
}

export interface CalledDispatchSummary {
  /** The channels tried; empty when the call was undone first, the ticket has none, or the guard refused them all. */
  channels: NotificationChannel[];
}

/**
 * The second message, "it's your turn" (QM-68), for the call made at `calledAt`. Run once per
 * call: only the request whose atomic claim moved the ticket to IN_PROGRESS (call-next, or Start
 * at the desk) schedules it, the same claim that keeps two desks from calling one ticket. A call
 * undone or superseded before this runs no longer matches `calledAt`, so nothing goes out for it.
 *
 * Push goes to the ticket's own account; the text alert (SMS, or WhatsApp once enabled; never both)
 * only to the account's verified phone read now (QM-214), or a walk-in's phone its visitor confirmed
 * at the desk (QM-215), only if the ticket holds consent, and
 * only past the guard (`textAlertGuard.ts`), which also stops a second CALLED text after an undo.
 */
export async function dispatchCalledNotification(
  prisma: PrismaClient,
  queueEntryId: string,
  calledAt: Date,
  providers: NotificationProviders = defaultNotificationProviders,
): Promise<CalledDispatchSummary> {
  const entry = await prisma.queueEntry.findUnique({
    where: { id: queueEntryId },
    select: {
      id: true,
      userId: true,
      phoneNumber: true,
      smsConsent: true,
      tokenNumber: true,
      entryType: true,
      phoneVerifiedAt: true,
      status: true,
      calledAt: true,
      locationId: true,
      user: { select: ACCOUNT_PHONE_SELECT },
      location: {
        select: { name: true, organizationId: true, organization: { select: { deletedAt: true, reviewStatus: true } } },
      },
    },
  });
  if (!entry || entry.status !== "IN_PROGRESS" || entry.calledAt?.getTime() !== calledAt.getTime()) {
    return { channels: [] };
  }
  // QM-81: nothing goes out, and nothing is logged, for a clinic visitors can't see.
  if (!isOrganizationVisibleToVisitors(entry.location.organization)) return { channels: [] };

  const alert: AlertFacts = { kind: "CALLED", queueEntryId: entry.id, tokenNumber: entry.tokenNumber, positionAhead: 0 };
  const channels = alertChannels({ ...entry, organizationId: entry.location.organizationId }, alert, entry.location.name, providers);
  if (channels.length === 0) return { channels: [] };

  const tried = await deliverAll(prisma, alert, channels);
  // Every channel was refused by the guard: its NOTIFICATION_SUPPRESSED rows are the record.
  if (tried.length === 0) return { channels: [] };
  await prisma.auditLog.create({
    data: {
      actorId: null,
      action: "QUEUE_CALL_NOTIFIED",
      entityType: "QueueEntry",
      entityId: entry.id,
      metadata: {
        locationId: entry.locationId,
        calledAt: calledAt.toISOString(),
        channels: tried,
      },
    },
  });
  return { channels: tried };
}

type Channel =
  | {
      channel: NotificationChannel;
      send: () => Promise<ProviderDeliveryResult>;
      /** A text alert: reserved through the guard before `send` runs (QM-213). Absent for push. */
      text?: TextAlertRequest;
    }
  /** A text alert with no destination it may go to (QM-214): recorded as suppressed, never sent. */
  | { channel: TextChannel; refused: SuppressionReason };

/** What the dispatcher reads of a ticket's account, when it sends (QM-214, ADR-008 decision 4). */
const ACCOUNT_PHONE_SELECT = { phone: true, phoneVerifiedAt: true, deletedAt: true } as const;

interface AccountPhone {
  phone: string | null;
  phoneVerifiedAt: Date | null;
  deletedAt: Date | null;
}

/**
 * Where a consented ticket's text alert may go, on every phone channel (SMS and WhatsApp alike), or
 * why it can't (ADR-008 decision 4):
 *
 * - an online ticket: the account's current phone, read now, only while it is verified, the account
 *   isn't deleted and the phone is an Indian mobile. Never `QueueEntry.phoneNumber`, which was
 *   typed at join and may no longer be the account's: a verified phone change reaches every active
 *   ticket's next alert, and an unverified one stops texts until it is verified;
 * - a walk-in: the ticket's own number, only once its visitor read back a desk code (QM-215,
 *   `QueueEntry.phoneVerifiedAt`): staff type the number, and until then nobody has proved it is the
 *   visitor's. It fails closed here, whatever the guard does. A walk-in with no number stored ("",
 *   QM-65) is simply not texted.
 */
function textDestination(entry: {
  entryType: EntryType;
  phoneNumber: string;
  phoneVerifiedAt: Date | null;
  user: AccountPhone | null;
}): { phoneNumber: string } | { refused: SuppressionReason } | null {
  if (entry.entryType === "WALK_IN") {
    if (!entry.phoneNumber) return null;
    if (!entry.phoneVerifiedAt) return { refused: "WALK_IN" };
    return isAllowedTextDestination(entry.phoneNumber) ? { phoneNumber: entry.phoneNumber } : { refused: "DESTINATION_NOT_ALLOWED" };
  }
  const account = entry.user;
  if (!account || account.deletedAt || !account.phoneVerifiedAt || !account.phone) return { refused: "PHONE_NOT_VERIFIED" };
  // Verification takes Indian mobiles only, so this holds unless a row was written by hand.
  return isAllowedTextDestination(account.phone) ? { phoneNumber: account.phone } : { refused: "DESTINATION_NOT_ALLOWED" };
}

/** What every channel's alert is built from: no names (QM-129). */
interface AlertFacts {
  kind: NotificationKind;
  queueEntryId: string;
  tokenNumber: number;
  positionAhead: number;
}

/**
 * Push to the ticket's own account; one text alert, only with consent, to the destination
 * `textDestination` allows (QM-213: SMS, or WhatsApp when `TEXT_ALERT_CHANNEL` says so, never both
 * and no fallback). Only push gets the location's name (QM-129); the SMS/WhatsApp alert's type has
 * no place for one.
 */
function alertChannels(
  entry: {
    id: string;
    userId: string | null;
    smsConsent: boolean;
    phoneNumber: string;
    entryType: EntryType;
    phoneVerifiedAt: Date | null;
    organizationId: string;
    user: AccountPhone | null;
  },
  alert: AlertFacts,
  locationName: string,
  providers: NotificationProviders,
): Channel[] {
  const channels: Channel[] = [];

  const userId = entry.userId;
  if (userId) {
    channels.push({
      channel: "PUSH",
      send: () => providers.sendPush({ ...alert, userId, locationName }),
    });
  }

  const destination = entry.smsConsent ? textDestination(entry) : null;
  if (!destination) return channels;
  const channel = textAlertChannel();
  if ("refused" in destination) {
    channels.push({ channel, refused: destination.refused });
    return channels;
  }
  const text = { ...alert, phoneNumber: destination.phoneNumber };
  channels.push({
    channel,
    send: () => (channel === "WHATSAPP" ? providers.sendWhatsApp(text) : providers.sendSms(text)),
    text: {
      queueEntryId: entry.id,
      kind: alert.kind,
      channel,
      phoneNumber: destination.phoneNumber,
      userId: entry.userId,
      organizationId: entry.organizationId,
      entryType: entry.entryType,
      phoneConfirmed: Boolean(entry.phoneVerifiedAt),
    },
  });
  return channels;
}

/** Sends every channel of one alert at once (QM-70) and returns the channels that were tried. */
async function deliverAll(prisma: PrismaClient, alert: AlertFacts, channels: Channel[]): Promise<NotificationChannel[]> {
  const tried = await settleAll(channels.map((item) => sendAndLog(prisma, alert.queueEntryId, alert.kind, item)));
  return tried.filter((channel): channel is NotificationChannel => channel !== null);
}

/**
 * Sends one channel and records the outcome; null when a text alert was refused, for want of a
 * destination (QM-214) or by the guard, which then sends and logs nothing (its audit row is the record). A text alert's row is reserved as PENDING
 * before the send and updated here (QM-213); push's row is written after the send.
 * A provider that throws is logged as FAILED.
 * The row holds a fixed code only (QM-151): the visitor and staff read it, and an error's text can
 * name hosts, accounts or tokens. A send that threw is reported to the server log and Sentry as
 * structured facts only (see `reportThrownSend`); its message text goes nowhere.
 */
async function sendAndLog(
  prisma: PrismaClient,
  queueEntryId: string,
  kind: NotificationKind,
  item: Channel,
): Promise<NotificationChannel | null> {
  if ("refused" in item) {
    await recordTextAlertSuppressed(prisma, { queueEntryId, channel: item.channel, kind }, item.refused);
    return null;
  }
  let logId: string | null = null;
  if (item.text) {
    const reservation = await reserveTextAlert(prisma, item.text);
    if (!reservation.ok) return null;
    logId = reservation.logId;
  }

  let result: ProviderDeliveryResult;
  let thrown: ThrownErrorFacts | null = null;
  try {
    result = await item.send();
  } catch (err) {
    thrown = thrownErrorFacts(err);
    result = { ok: false, errorCode: thrownErrorCode(err) };
  }

  const errorCode = result.ok ? null : toNotificationErrorCode(result.errorCode);
  const outcome: TextAlertOutcome = {
    status: result.ok ? "SENT" : "FAILED",
    providerMessageId: result.providerMessageId ?? null,
    errorMessage: errorCode,
  };
  const row = logId
    ? await settleTextAlert(prisma, logId, outcome)
    : await prisma.notificationLog.create({
        data: { queueEntryId, kind, channel: item.channel, ...outcome },
        select: { id: true },
      });
  if (thrown && errorCode) {
    reportThrownSend({ notificationLogId: row.id, channel: item.channel, kind, code: errorCode, ...thrown });
  }
  return item.channel;
}

/**
 * A send that threw, as fixed-shape fields only: the log row's id, channel, kind, our code, the
 * error's class name and a system error code. Grouped in Sentry by channel and error class, so an
 * outage shows as one issue; spike protection caps a burst.
 */
function reportThrownSend(facts: {
  notificationLogId: string;
  channel: NotificationChannel;
  kind: NotificationKind;
  code: string;
} & ThrownErrorFacts): void {
  console.error(`[notifications] send failed ${JSON.stringify(facts)}`);
  Sentry.captureMessage("Notification send failed", {
    level: "error",
    tags: {
      notification_log_id: facts.notificationLogId,
      channel: facts.channel,
      kind: facts.kind,
      code: facts.code,
      error_name: facts.errorName,
      ...(facts.systemCode ? { system_code: facts.systemCode } : {}),
    },
    fingerprint: ["notification-send", facts.channel, facts.errorName],
  });
}

/** Waits for every task, so one failure can't cut the others short, then rethrows the first. */
async function settleAll<T>(tasks: Array<Promise<T>>): Promise<T[]> {
  const settled = await Promise.allSettled(tasks);
  const failed = settled.find((r) => r.status === "rejected");
  if (failed) throw failed.reason;
  return settled.map((r) => (r as PromiseFulfilledResult<T>).value);
}
