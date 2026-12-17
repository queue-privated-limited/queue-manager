import { ACTIVE_TICKET_LIMIT_MESSAGE, MAX_ACTIVE_TICKETS } from "@qm/shared";
import type { EntryType, Gender, Prisma, PrismaClient, QueueStatus } from "../../../generated/prisma/client";
import { isVisibleToVisitors } from "../locations/visibility";
import { getLocationQueueDate } from "./date";
import { isClosedForToday } from "./dayClose";
import { expireStaleEntries } from "./expire";
import { lockAccount, lockIdempotencyKey, lockLocationForAdmission } from "./locks";

export const ACTIVE_QUEUE_STATUSES: QueueStatus[] = [
  "WAITING",
  "NOTIFIED",
  "IN_PROGRESS",
];

export interface CreateQueueEntryInput {
  locationId: string;
  userId?: string | null;
  patientName: string;
  gender?: Gender | null;
  age?: number | null;
  phoneNumber: string;
  smsConsent: boolean;
  entryType: EntryType;
  idempotencyKey?: string | null;
  actorId?: string | null;
  /** Walk-ins (QM-65): refuse with DUPLICATE_PHONE if this phone has an active token today. */
  checkDuplicatePhone?: boolean;
  /**
   * QM-81: a visitor's own join. Only a clinic visitors may see (`isVisibleToVisitors`) can be
   * joined; any other answers LOCATION_NOT_FOUND, like an unknown id. Walk-ins leave it off: staff
   * run the desk while their clinic is under review.
   */
  visitorJoin?: boolean;
}

export type AllocateResult =
  | {
      ok: true;
      replayed: boolean;
      entry: {
        id: string;
        locationId: string;
        locationName: string;
        patientName: string;
        gender?: Gender | null;
        age?: number | null;
        tokenNumber: number;
        queueDate: Date;
        entryType: EntryType;
        status: QueueStatus;
        notifiedAt: Date | null;
        createdAt: Date;
      };
      positionAhead: number;
    }
  | {
      ok: false;
      status: 404 | 409;
      code: string;
      message: string;
      details?: unknown;
    };

/**
 * The visitor's tickets that hold a place right now, at every clinic (QM-74). A ticket left active
 * on an earlier queue day of its clinic doesn't: it is expired the next time that clinic is used.
 */
async function countLiveActiveTickets(tx: Prisma.TransactionClient, userId: string): Promise<number> {
  const held = await tx.queueEntry.findMany({
    where: { userId, status: { in: ACTIVE_QUEUE_STATUSES } },
    select: { queueDate: true, location: { select: { timezone: true } } },
  });
  return held.filter((e) => e.queueDate >= getLocationQueueDate(e.location.timezone)).length;
}

/**
 * The next sequential `tokenNumber` for `(locationId, queueDate)`. Call it only while holding the
 * clinic's row lock (`lib/queue/locks.ts`), so two writers can't read the same maximum.
 */
export async function nextTokenNumber(
  tx: Pick<Prisma.TransactionClient, "queueEntry">,
  locationId: string,
  queueDate: Date,
): Promise<number> {
  const maxAgg = await tx.queueEntry.aggregate({
    where: { locationId, queueDate },
    _max: { tokenNumber: true },
  });
  return (maxAgg._max.tokenNumber ?? 0) + 1;
}

/**
 * Atomically allocate the next sequential `tokenNumber` for `(locationId, queueDate)`
 * inside a transaction, locking the `ServiceLocation` row (`FOR UPDATE`).
 *
 * An online join (one with a `userId`) first takes the account's lock, so the active-ticket cap
 * (QM-74) is counted only after any other join of theirs has committed or rolled back. A request
 * with an idempotency key then takes that key's lock (QM-173), for joins too, where the account
 * lock already orders one account's keys, so every caller gets the same guard. The lock order and
 * why it can't deadlock are in `lib/queue/locks.ts`.
 */
export async function allocateQueueEntry(
  prisma: PrismaClient,
  input: CreateQueueEntryInput,
): Promise<AllocateResult> {
  return prisma.$transaction(async (tx) => {
    if (input.userId) await lockAccount(tx, input.userId);
    if (input.idempotencyKey) await lockIdempotencyKey(tx, input.idempotencyKey);

    // Lock the location row to serialize concurrent tokenNumber allocations; a visitor's join of a
    // clinic that isn't approved is refused here, before the replay and QUEUE_CLOSED below (QM-81).
    const location = await lockLocationForAdmission(tx, input.locationId);
    if (!location || location.deletedAt || (input.visitorJoin && !isVisibleToVisitors(location))) {
      return {
        ok: false,
        status: 404,
        code: "LOCATION_NOT_FOUND",
        message: "Service location not found",
      };
    }

    // QM-62: the first join or walk-in of a new queue day closes out the previous days.
    // Not published here: the join/walk-in route publishes after this transaction commits.
    await expireStaleEntries(tx, location, { publish: false });

    if (input.idempotencyKey) {
      const existingByKey = await tx.queueEntry.findUnique({
        where: { idempotencyKey: input.idempotencyKey },
      });
      if (existingByKey) {
        // Routes scope keys to the caller (QM-152: "join:<userId>:", "walkin:<staffId>:"), so the
        // userId check is defense in depth, not how another account's key is told apart.
        // Walk-ins (QM-65): the key must also be for the same patient, or it's a different request.
        const differentWalkIn =
          input.entryType === "WALK_IN" &&
          (existingByKey.patientName !== input.patientName || existingByKey.phoneNumber !== input.phoneNumber);
        if (
          existingByKey.userId !== (input.userId ?? null) ||
          existingByKey.locationId !== input.locationId ||
          differentWalkIn
        ) {
          return {
            ok: false,
            status: 409,
            code: "IDEMPOTENCY_KEY_CONFLICT",
            message: "Idempotency key already used for a different request",
          };
        }

        const positionAhead = ACTIVE_QUEUE_STATUSES.includes(existingByKey.status)
          ? await tx.queueEntry.count({
              where: {
                locationId: existingByKey.locationId,
                queueDate: existingByKey.queueDate,
                status: { in: ACTIVE_QUEUE_STATUSES },
                tokenNumber: { lt: existingByKey.tokenNumber },
              },
            })
          : 0;
        return {
          ok: true,
          replayed: true,
          entry: { ...existingByKey, locationName: location.name },
          positionAhead,
        };
      }
    }

    if (!location.isQueueOpen) {
      return {
        ok: false,
        status: 409,
        code: "QUEUE_CLOSED",
        message: "Queue is currently closed for this location",
      };
    }

    // QM-67: ended with "Close day". It applies to that queue day only, so tomorrow's first join
    // goes through without anyone reopening.
    if (isClosedForToday(location)) {
      return {
        ok: false,
        status: 409,
        code: "QUEUE_CLOSED",
        message: "Queue is closed for today at this location",
      };
    }

    const queueDate = getLocationQueueDate(location.timezone);

    if (input.userId) {
      const duplicate = await tx.queueEntry.findFirst({
        where: {
          locationId: input.locationId,
          queueDate,
          userId: input.userId,
          status: { in: ACTIVE_QUEUE_STATUSES },
        },
      });
      if (duplicate) {
        return {
          ok: false,
          status: 409,
          code: "ALREADY_IN_QUEUE",
          message: "You already have an active queue entry at this location today",
        };
      }

      if ((await countLiveActiveTickets(tx, input.userId)) >= MAX_ACTIVE_TICKETS) {
        return {
          ok: false,
          status: 409,
          code: "ACTIVE_TICKET_LIMIT",
          message: ACTIVE_TICKET_LIMIT_MESSAGE,
          details: { limit: MAX_ACTIVE_TICKETS },
        };
      }
    }

    // An empty phone (a walk-in without one) matches nothing: "" is never checked.
    if (input.checkDuplicatePhone && input.phoneNumber) {
      const samePhone = await tx.queueEntry.findFirst({
        where: {
          locationId: input.locationId,
          queueDate,
          phoneNumber: input.phoneNumber,
          status: { in: ACTIVE_QUEUE_STATUSES },
        },
        select: { tokenNumber: true },
        orderBy: { tokenNumber: "asc" },
      });
      if (samePhone) {
        return {
          ok: false,
          status: 409,
          code: "DUPLICATE_PHONE",
          message: `Token ${samePhone.tokenNumber} already has this phone number today`,
          details: { tokenNumber: samePhone.tokenNumber },
        };
      }
    }

    const nextToken = await nextTokenNumber(tx, input.locationId, queueDate);

    const created = await tx.queueEntry.create({
      data: {
        locationId: input.locationId,
        userId: input.userId ?? null,
        patientName: input.patientName,
        gender: input.gender ?? null,
        age: input.age ?? null,
        phoneNumber: input.phoneNumber,
        smsConsent: input.smsConsent,
        idempotencyKey: input.idempotencyKey ?? null,
        tokenNumber: nextToken,
        queueDate,
        entryType: input.entryType,
        status: "WAITING",
      },
    });

    const positionAhead = await tx.queueEntry.count({
      where: {
        locationId: created.locationId,
        queueDate: created.queueDate,
        status: { in: ACTIVE_QUEUE_STATUSES },
        tokenNumber: { lt: created.tokenNumber },
      },
    });

    await tx.auditLog.create({
      data: {
        actorId: input.actorId ?? input.userId ?? null,
        action:
          input.entryType === "WALK_IN" ? "WALKIN_CREATED" : "QUEUE_JOINED",
        entityType: "QueueEntry",
        entityId: created.id,
        metadata: {
          locationId: created.locationId,
          tokenNumber: created.tokenNumber,
          entryType: created.entryType,
        },
      },
    });

    return {
      ok: true,
      replayed: false,
      entry: { ...created, locationName: location.name },
      positionAhead,
    };
  });
}
