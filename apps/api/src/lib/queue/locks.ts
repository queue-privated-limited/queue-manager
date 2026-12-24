import type { Prisma } from "../../../generated/prisma/client";

type Tx = Pick<Prisma.TransactionClient, "$queryRaw">;

/**
 * The queue's locks (QM-188): the queue-entry lifecycle (`lifecycle.ts`: joins, walk-ins,
 * call-next, desk moves and Close day) takes them here, and only here, inside its transaction.
 * Writers outside it (expiry, the alert dispatcher, account deletion) take none of them.
 *
 * **Lock order is always account, then idempotency key, then the clinic's `ServiceLocation` row.**
 * A transaction takes at most one of each, in that order, and nothing else takes these advisory
 * locks, so they can't deadlock (QM-173). Two different keys with one 32-bit hash only wait for
 * each other.
 *
 * - The account lock (`lockAccount`) makes one visitor's joins run one at a time whichever clinics
 *   they are for, so the active-ticket cap (QM-74) is counted after any other join of theirs has
 *   committed or rolled back. Under READ COMMITTED each statement sees everything committed before
 *   it started, so a count taken after the lock is current.
 * - The key lock (`lockIdempotencyKey`) makes requests with one idempotency key run one at a time
 *   even when they are for different clinics and so lock different clinic rows. The second one's
 *   key lookup then sees the first one's entry and replays it or answers IDEMPOTENCY_KEY_CONFLICT,
 *   instead of both missing and the second insert failing on the key's unique index. It uses the
 *   two-key form, `pg_advisory_xact_lock(173, hashtext(key))`: Postgres keeps two-key locks apart
 *   from one-key locks, which are the account lock and `pending-signup:`
 *   (`lib/auth/pendingSignup.ts`). So no key, however it is chosen, can hash onto an account's or
 *   a sign-up's lock. The text-alert guard's locks (`lib/notifications/textAlertGuard.ts`, QM-213)
 *   are two-key with 213, a class of their own, and are taken by the dispatcher, never while a
 *   queue lock is held.
 * - The clinic's row lock (`lockLocationForAdmission`, `lockLocationRow`) serializes everything
 *   that hands out or takes back a place in one clinic's line: token allocation, calling the next
 *   ticket, reactivating a finished entry and closing the day.
 */
export async function lockAccount(tx: Tx, userId: string): Promise<void> {
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${`active-tickets:${userId}`}))`;
}

/** The idempotency-key lock (QM-173); see the lock order above. */
export async function lockIdempotencyKey(tx: Tx, key: string): Promise<void> {
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(173, hashtext(${key}))`;
}

/** The clinic's row lock, for a writer that needs only the lock. */
export async function lockLocationRow(tx: Tx, locationId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM "ServiceLocation" WHERE id = ${locationId} FOR UPDATE`;
}

export interface AdmissionLocationRow {
  id: string;
  name: string;
  timezone: string;
  isQueueOpen: boolean;
  closedOn: Date | null;
  deletedAt: Date | null;
  organizationDeletedAt: Date | null;
  reviewStatus: string;
}

/**
 * The clinic's row lock for a join or walk-in, read with what admission decides on. QM-81: the
 * clinic's review columns come with it (only the location row is locked), so a visitor's join of a
 * clinic that isn't approved is refused with this one query, the same answer and query count as an
 * unknown id. Undefined when there is no such location.
 */
export async function lockLocationForAdmission(tx: Tx, locationId: string): Promise<AdmissionLocationRow | undefined> {
  const rows = await tx.$queryRaw<AdmissionLocationRow[]>`SELECT l.id, l.name, l.timezone, l."isQueueOpen", l."closedOn", l."deletedAt",
        o."deletedAt" AS "organizationDeletedAt", o."reviewStatus"::text AS "reviewStatus"
      FROM "ServiceLocation" l JOIN "Organization" o ON o.id = l."organizationId"
      WHERE l.id = ${locationId} FOR UPDATE OF l`;
  return rows[0];
}
