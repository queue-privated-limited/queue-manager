import type { Prisma, PrismaClient } from "../../../generated/prisma/client";
import { getLocationQueueDate } from "./date";
import { publishQueueUpdate } from "./events";
import { ACTIVE_QUEUE_STATUSES } from "@qm/shared";

type Tx = Pick<Prisma.TransactionClient, "queueEntry" | "auditLog">;
/** The root client (runs its own transaction) or a caller's transaction client. */
type Db = Tx | (Tx & Pick<PrismaClient, "$transaction" | "$connect">);

type Options = {
  now?: Date;
  /**
   * Publish a live update after expiring. Pass false inside a caller's transaction and publish
   * after it commits, so listeners never refetch before the change is visible.
   */
  publish?: boolean;
};

/**
 * Run on the caller's transaction, or open one so the update and its audit row land together.
 * Only the root client has `$connect`; a Prisma 7 transaction client still has `$transaction`
 * (for nested transactions), so that can't be used to tell them apart.
 */
async function atomically<T>(db: Db, work: (tx: Tx) => Promise<T>): Promise<T> {
  return "$connect" in db && "$transaction" in db ? db.$transaction((tx) => work(tx)) : work(db);
}

/**
 * Close out a location's previous queue days (QM-62). Active entries (waiting, notified or in
 * progress) from before the location's current queue day become EXPIRED, so they stop showing as
 * live to visitors and stop skewing insights. Runs lazily at the start of location-scoped requests
 * (no cron on the free tier); with nothing to expire it is a single indexed update.
 */
export async function expireStaleEntries(
  db: Db,
  location: { id: string; timezone: string },
  { now = new Date(), publish = true }: Options = {},
): Promise<{ expired: number }> {
  const today = getLocationQueueDate(location.timezone, now);
  const expired = await atomically(db, async (tx) => {
    const { count } = await tx.queueEntry.updateMany({
      where: { locationId: location.id, queueDate: { lt: today }, status: { in: ACTIVE_QUEUE_STATUSES } },
      data: { status: "EXPIRED" },
    });
    if (count > 0) {
      await tx.auditLog.create({
        data: {
          actorId: null,
          action: "QUEUE_DAY_EXPIRED",
          entityType: "ServiceLocation",
          entityId: location.id,
          metadata: { expired: count, before: today.toISOString().slice(0, 10) },
        },
      });
    }
    return count;
  });
  if (expired > 0 && publish) publishQueueUpdate(location.id, "status");
  return { expired };
}

/**
 * A deleted location can't serve anyone: expire all of its active entries, with an audit row
 * (QM-62). Called inside the delete transaction; the caller publishes after commit.
 */
export async function expireLocationEntries(tx: Tx, locationId: string): Promise<{ expired: number }> {
  const { count } = await tx.queueEntry.updateMany({
    where: { locationId, status: { in: ACTIVE_QUEUE_STATUSES } },
    data: { status: "EXPIRED" },
  });
  if (count > 0) {
    await tx.auditLog.create({
      data: {
        actorId: null,
        action: "QUEUE_ENTRIES_EXPIRED_LOCATION_DELETED",
        entityType: "ServiceLocation",
        entityId: locationId,
        metadata: { expired: count },
      },
    });
  }
  return { expired: count };
}
