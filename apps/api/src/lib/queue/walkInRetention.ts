import { Prisma, type PrismaClient } from "../../../generated/prisma/client";

/** How long after the visit's clinic day a walk-in's details stay (owner decisions, QM-228 and QM-233). */
export const WALK_IN_RETENTION_DAYS = 90;
/** What replaces the name. A walk-in had no account, so not `DELETED_PATIENT_NAME`. */
export const ERASED_WALK_IN_NAME = "Name removed";
/** Tickets per statement: short row locks, whatever the backlog. */
const BATCH_SIZE = 500;
/** Statements per run; a larger backlog goes on in the next run. */
const MAX_BATCHES = 20;

/**
 * The walk-ins due for erasure, oldest first: past the 90 days, with something left to erase. That
 * includes a ticket whose name and phone went before the sweep also took age, gender and notes
 * (QM-233). All but the date is, word for word, the condition of the partial index
 * "QueueEntry_walk_in_details_due_idx", which keeps each run cheap; change them together.
 */
export const dueWalkIns = (now: Date, limit: number) => Prisma.sql`
  SELECT id FROM "QueueEntry"
  WHERE "entryType" = 'WALK_IN' AND "userId" IS NULL
    AND ("anonymizedAt" IS NULL OR "age" IS NOT NULL OR "gender" IS NOT NULL OR "notes" IS NOT NULL)
    AND "queueDate" < (${now.toISOString()}::timestamptz AT TIME ZONE 'UTC')::date - ${WALK_IN_RETENTION_DAYS}::int
  ORDER BY "queueDate"
  LIMIT ${limit}
  FOR UPDATE SKIP LOCKED
`;

/**
 * Erases the name, phone, age, gender and visit notes of walk-ins whose visit was more than 90 days
 * ago (QM-228, QM-233): they have no account to delete. The ticket stays, so counts and Insights
 * don't change. Returns how many.
 *
 * - The visit is the ticket's `queueDate`, which every ticket has, so one that never finished is
 *   covered too. Due from the 91st day after it, in UTC: 05:30 in India, after 90 whole days.
 * - Online tickets are never touched: they follow account deletion (`deleteAccountData`).
 * - The provider's message id goes too: it can be looked up to the number.
 * - `updatedAt` stays, as this is no change to the visit.
 *
 * Each batch is one statement, so a ticket and its log change together. SKIP LOCKED: two instances
 * take different tickets, and a ticket someone is writing is left for a later run.
 */
export async function eraseOldWalkInDetails(
  db: Pick<PrismaClient, "$queryRaw">,
  now: Date = new Date(),
  { batchSize = BATCH_SIZE, maxBatches = MAX_BATCHES }: { batchSize?: number; maxBatches?: number } = {},
): Promise<number> {
  let total = 0;
  for (let batch = 0; batch < maxBatches; batch += 1) {
    const [result] = await db.$queryRaw<{ erased: number }[]>`
      WITH due AS (${dueWalkIns(now, batchSize)}),
      logs AS (
        UPDATE "NotificationLog" SET "providerMessageId" = NULL
        WHERE "queueEntryId" IN (SELECT id FROM due) AND "providerMessageId" IS NOT NULL
      ),
      erased AS (
        UPDATE "QueueEntry" e
        SET "patientName" = ${ERASED_WALK_IN_NAME}, "phoneNumber" = '',
            "age" = NULL, "gender" = NULL, "notes" = NULL,
            "anonymizedAt" = ${now.toISOString()}::timestamptz AT TIME ZONE 'UTC'
        FROM due WHERE e.id = due.id
        RETURNING e.id
      )
      SELECT count(*)::int AS erased FROM erased
    `;
    const erased = result?.erased ?? 0;
    total += erased;
    if (erased < batchSize) break;
  }
  return total;
}
