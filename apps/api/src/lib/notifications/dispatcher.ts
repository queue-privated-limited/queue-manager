import * as Sentry from "@sentry/nextjs";
import type { NotificationChannel, PrismaClient } from "../../../generated/prisma/client";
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
    select: { id: true, name: true, notifyThreshold: true },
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
      status: true,
      notifiedAt: true,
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
      const channels = alertChannels(entry, alert, location.name, providers);

      deliveries.push(async () => {
        await settleAll(channels.map((item) => sendAndLog(prisma, entry.id, "APPROACHING", item)));
        await prisma.auditLog.create({
          data: {
            actorId: null,
            action: "QUEUE_NOTIFIED",
            entityType: "QueueEntry",
            entityId: entry.id,
            metadata: {
              locationId,
              positionAhead,
              channels: channels.map((c) => c.channel),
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

export interface CalledDispatchSummary {
  /** The channels tried; empty when the call was undone first or the ticket has none. */
  channels: NotificationChannel[];
}

/**
 * The second message, "it's your turn" (QM-68), for the call made at `calledAt`. Run once per
 * call: only the request whose atomic claim moved the ticket to IN_PROGRESS (call-next, or Start
 * at the desk) schedules it, the same claim that keeps two desks from calling one ticket. A call
 * undone or superseded before this runs no longer matches `calledAt`, so nothing goes out for it.
 *
 * Push goes to the ticket's own account; SMS and WhatsApp only to the number stored on the ticket,
 * and only if its holder agreed to alerts when joining. Nobody else's number is ever looked up.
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
      status: true,
      calledAt: true,
      locationId: true,
      location: { select: { name: true, organization: { select: { deletedAt: true, reviewStatus: true } } } },
    },
  });
  if (!entry || entry.status !== "IN_PROGRESS" || entry.calledAt?.getTime() !== calledAt.getTime()) {
    return { channels: [] };
  }
  // QM-81: nothing goes out, and nothing is logged, for a clinic visitors can't see.
  if (!isOrganizationVisibleToVisitors(entry.location.organization)) return { channels: [] };

  const alert: AlertFacts = { kind: "CALLED", queueEntryId: entry.id, tokenNumber: entry.tokenNumber, positionAhead: 0 };
  const channels = alertChannels(entry, alert, entry.location.name, providers);
  if (channels.length === 0) return { channels: [] };

  await settleAll(channels.map((item) => sendAndLog(prisma, entry.id, "CALLED", item)));
  await prisma.auditLog.create({
    data: {
      actorId: null,
      action: "QUEUE_CALL_NOTIFIED",
      entityType: "QueueEntry",
      entityId: entry.id,
      metadata: {
        locationId: entry.locationId,
        calledAt: calledAt.toISOString(),
        channels: channels.map((c) => c.channel),
      },
    },
  });
  return { channels: channels.map((c) => c.channel) };
}

interface Channel {
  channel: NotificationChannel;
  send: () => Promise<ProviderDeliveryResult>;
}

/** What every channel's alert is built from: no names (QM-129). */
interface AlertFacts {
  kind: NotificationKind;
  queueEntryId: string;
  tokenNumber: number;
  positionAhead: number;
}

/**
 * Push to the ticket's own account; SMS and WhatsApp to its own number, only with consent.
 * Only push gets the location's name (QM-129); the SMS/WhatsApp alert's type has no place for one.
 */
function alertChannels(
  entry: { userId: string | null; smsConsent: boolean; phoneNumber: string },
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

  // A walk-in without a phone is stored with "" (QM-65): never text an empty number.
  if (entry.smsConsent && entry.phoneNumber) {
    const text = { ...alert, phoneNumber: entry.phoneNumber };
    channels.push(
      { channel: "SMS", send: () => providers.sendSms(text) },
      { channel: "WHATSAPP", send: () => providers.sendWhatsApp(text) },
    );
  }
  return channels;
}

/**
 * Sends one channel and records the outcome. A provider that throws is logged as FAILED.
 * The row holds a fixed code only (QM-151): the visitor and staff read it, and an error's text can
 * name hosts, accounts or tokens. A send that threw is reported to the server log and Sentry as
 * structured facts only (see `reportThrownSend`); its message text goes nowhere.
 */
async function sendAndLog(
  prisma: PrismaClient,
  queueEntryId: string,
  kind: NotificationKind,
  item: Channel,
): Promise<void> {
  let result: ProviderDeliveryResult;
  let thrown: ThrownErrorFacts | null = null;
  try {
    result = await item.send();
  } catch (err) {
    thrown = thrownErrorFacts(err);
    result = { ok: false, errorCode: thrownErrorCode(err) };
  }

  const errorCode = result.ok ? null : toNotificationErrorCode(result.errorCode);
  const row = await prisma.notificationLog.create({
    data: {
      queueEntryId,
      kind,
      channel: item.channel,
      status: result.ok ? "SENT" : "FAILED",
      providerMessageId: result.providerMessageId ?? null,
      errorMessage: errorCode,
    },
  });
  if (thrown && errorCode) {
    reportThrownSend({ notificationLogId: row.id, channel: item.channel, kind, code: errorCode, ...thrown });
  }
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
async function settleAll(tasks: Array<Promise<void>>): Promise<void> {
  const failed = (await Promise.allSettled(tasks)).find((r) => r.status === "rejected");
  if (failed) throw failed.reason;
}
