import { ACTIVE_TICKET_LIMIT_MESSAGE, MAX_ACTIVE_TICKETS } from "@qm/shared";
import type { EntryType, Gender, Prisma, PrismaClient, QueueStatus } from "../../../generated/prisma/client";
import { isVisibleToVisitors } from "../locations/visibility";
import { getLocationQueueDate } from "./date";
import { isClosedForToday } from "./dayClose";
import { expireStaleEntries } from "./expire";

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
 * Atomically allocate the next sequential `tokenNumber` for `(locationId, queueDate)`
 * inside a transaction, locking the `ServiceLocation` row (`FOR UPDATE`).
 *
 * An online join (one with a `userId`) first takes a transaction-scoped advisory lock on the
 * account, so that account's joins run one at a time whichever clinics they are for, and the
 * active-ticket cap (QM-74) is counted only after any other join of theirs has committed or rolled
 * back. Under READ COMMITTED each statement sees everything committed before it started, so the
 * count taken after the lock is current.
 *
 * A request with an idempotency key then takes a transaction-scoped advisory lock on that key
 * (QM-173), so requests with one key run one at a time even when they are for different clinics
 * and so lock different clinic rows. The second one's key lookup then sees the first one's entry
 * and replays it or answers IDEMPOTENCY_KEY_CONFLICT, instead of both missing and the second
 * insert failing on the key's unique index.
 *
 * The key lock uses the two-key form, `pg_advisory_xact_lock(173, hashtext(key))`: Postgres keeps
 * two-key locks apart from one-key locks, which are the account lock above and `pending-signup:`
 * (`lib/auth/pendingSignup.ts`), the only other advisory lock in the API. So no key, however it is
 * chosen, can hash onto an account's or a sign-up's lock. It is taken for joins too,
 * where the account lock already orders one account's keys, so every caller gets the same guard.
 *
 * Lock order is always account, then key, then the clinic's row. A transaction takes at most one
 * of each, and nothing else takes these advisory locks, so they can't deadlock. Two different keys
 * with one 32-bit hash only wait for each other.
 */
export async function allocateQueueEntry(
  prisma: PrismaClient,
  input: CreateQueueEntryInput,
): Promise<AllocateResult> {
  return prisma.$transaction(async (tx) => {
    if (input.userId) {
      await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${`active-tickets:${input.userId}`}))`;
    }
    if (input.idempotencyKey) {
      await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(173, hashtext(${input.idempotencyKey}))`;
    }

    // Lock the location row to serialize concurrent tokenNumber allocations. QM-81: the clinic's
    // review columns come with it (only the location row is locked), so a visitor's join of a
    // clinic that isn't approved is refused here: before the replay and QUEUE_CLOSED below, with
    // this one query, the same answer and query count as an unknown id.
    const lockedRows = await tx.$queryRaw<
      Array<{
        id: string;
        name: string;
        timezone: string;
        isQueueOpen: boolean;
        closedOn: Date | null;
        deletedAt: Date | null;
        organizationDeletedAt: Date | null;
        reviewStatus: string;
      }>
    >`SELECT l.id, l.name, l.timezone, l."isQueueOpen", l."closedOn", l."deletedAt",
        o."deletedAt" AS "organizationDeletedAt", o."reviewStatus"::text AS "reviewStatus"
      FROM "ServiceLocation" l JOIN "Organization" o ON o.id = l."organizationId"
      WHERE l.id = ${input.locationId} FOR UPDATE OF l`;

    const location = lockedRows[0];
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

    const maxAgg = await tx.queueEntry.aggregate({
      where: { locationId: input.locationId, queueDate },
      _max: { tokenNumber: true },
    });
    const nextToken = (maxAgg._max.tokenNumber ?? 0) + 1;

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
