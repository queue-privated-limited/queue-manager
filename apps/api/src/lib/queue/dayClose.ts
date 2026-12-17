import type { PrismaClient, ServiceLocation } from "../../../generated/prisma/client";
import { WAITING_QUEUE_STATUSES, type ServiceLocationDto } from "@qm/shared";
import { getLocationQueueDate } from "./date";
import { lockLocationRow } from "./locks";

/** The location columns the API returns; `closedOn` becomes `closedForToday` in the DTO. */
export const LOCATION_SELECT = {
  id: true,
  organizationId: true,
  name: true,
  address: true,
  timezone: true,
  isQueueOpen: true,
  closedOn: true,
  notifyThreshold: true,
  createdAt: true,
} as const;

type LocationRow = Pick<ServiceLocation, keyof typeof LOCATION_SELECT>;

/**
 * "Close day" (QM-67) ends one queue day: `closedOn` holds that day, in the location's own time
 * zone. Once the location's queue day has moved on the close no longer applies, so the queue
 * opens again by itself the next day without anyone having to remember to reopen it.
 */
export function isClosedForToday(
  location: { timezone: string; closedOn: Date | null },
  now: Date = new Date(),
): boolean {
  if (location.closedOn === null) return false;
  return location.closedOn.getTime() >= getLocationQueueDate(location.timezone, now).getTime();
}

export function toLocationDto(location: LocationRow, now: Date = new Date()): ServiceLocationDto {
  return {
    id: location.id,
    organizationId: location.organizationId,
    name: location.name,
    address: location.address,
    timezone: location.timezone,
    isQueueOpen: location.isQueueOpen,
    closedForToday: isClosedForToday(location, now),
    notifyThreshold: location.notifyThreshold,
    createdAt: location.createdAt.toISOString(),
  };
}

type RootClient = Pick<PrismaClient, "$transaction">;

/**
 * End today's queue at a location: the tickets still waiting (WAITING, NOTIFIED) become EXPIRED
 * and no new ones are issued for the rest of the queue day. The patient being served is left
 * alone so the desk can finish the visit. The manual open switch (`isQueueOpen`) is not touched.
 * Callers go through `closeDay` (`lib/queue/lifecycle.ts`), which publishes the live update after
 * this returns.
 */
export async function closeQueueDay(
  prisma: RootClient,
  location: { id: string; timezone: string },
  actorId: string,
  now: Date = new Date(),
): Promise<{ location: LocationRow; expired: number }> {
  const today = getLocationQueueDate(location.timezone, now);
  return prisma.$transaction(async (tx) => {
    // Same lock as token allocation: a join either lands before the close (and is expired by it)
    // or sees the closed day and is refused.
    await lockLocationRow(tx, location.id);
    const { count } = await tx.queueEntry.updateMany({
      where: { locationId: location.id, queueDate: today, status: { in: WAITING_QUEUE_STATUSES } },
      data: { status: "EXPIRED" },
    });
    const updated = await tx.serviceLocation.update({
      where: { id: location.id },
      data: { closedOn: today },
      select: LOCATION_SELECT,
    });
    await tx.auditLog.create({
      data: {
        actorId,
        action: "QUEUE_DAY_CLOSED",
        entityType: "ServiceLocation",
        entityId: location.id,
        metadata: { expired: count, queueDate: today.toISOString().slice(0, 10) },
      },
    });
    return { location: updated, expired: count };
  });
}

/** Undo a Close day: new tickets can be issued again. Expired tickets stay expired. */
export async function reopenQueueDay(
  prisma: RootClient,
  location: { id: string },
  actorId: string,
): Promise<LocationRow> {
  return prisma.$transaction(async (tx) => {
    const updated = await tx.serviceLocation.update({
      where: { id: location.id },
      data: { closedOn: null },
      select: LOCATION_SELECT,
    });
    await tx.auditLog.create({
      data: { actorId, action: "QUEUE_DAY_REOPENED", entityType: "ServiceLocation", entityId: location.id },
    });
    return updated;
  });
}
