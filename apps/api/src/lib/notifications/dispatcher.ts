import type { NotificationChannel, PrismaClient } from "../../../generated/prisma/client";
import { publishQueueUpdate } from "@/lib/queue/events";
import { ACTIVE_QUEUE_STATUSES } from "@/lib/queue/token";
import {
  defaultNotificationProviders,
  type NotificationPayload,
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
  const location = await prisma.serviceLocation.findFirst({
    where: { id: locationId, deletedAt: null },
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
      patientName: true,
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

    const payload: NotificationPayload = {
      queueEntryId: entry.id,
      locationName: location.name,
      patientName: entry.patientName,
      tokenNumber: entry.tokenNumber,
      positionAhead,
      phoneNumber: entry.phoneNumber,
      userId: entry.userId,
    };

    const channels: Array<{
      channel: NotificationChannel;
      send: () => Promise<ProviderDeliveryResult>;
    }> = [];

    if (entry.userId) {
      channels.push({
        channel: "PUSH",
        send: () => providers.sendPush(payload),
      });
    }

    // A walk-in without a phone is stored with "" (QM-65): never text an empty number.
    if (entry.smsConsent && entry.phoneNumber) {
      channels.push(
        { channel: "SMS", send: () => providers.sendSms(payload) },
        { channel: "WHATSAPP", send: () => providers.sendWhatsApp(payload) },
      );
    }

    for (const item of channels) {
      let result: ProviderDeliveryResult;
      try {
        result = await item.send();
      } catch (err) {
        result = {
          ok: false,
          errorMessage: err instanceof Error ? err.message : "DISPATCH_ERROR",
        };
      }

      await prisma.notificationLog.create({
        data: {
          queueEntryId: entry.id,
          channel: item.channel,
          status: result.ok ? "SENT" : "FAILED",
          providerMessageId: result.providerMessageId ?? null,
          errorMessage: result.ok ? null : (result.errorMessage ?? "SEND_FAILED"),
        },
      });
    }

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
  }

  if (notifiedIds.length > 0) {
    publishQueueUpdate(locationId, "status");
  }

  return {
    notifiedCount: notifiedIds.length,
    entryIds: notifiedIds,
  };
}
