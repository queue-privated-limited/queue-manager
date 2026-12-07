import { Prisma, type PrismaClient } from "../../../generated/prisma/client";
import { QUEUE_DAY_START_HOUR } from "../queue/date";
import type { InsightTotals } from "./compute";

type Scope = {
  organizationId: string;
  /** One location, or null for every live location of the organization. */
  locationId: string | null;
  /** How many clinic days to cover, ending with each location's current one. */
  days: number;
  now?: Date;
};

/**
 * Count a period's queue entries in the database (QM-69), so a busy clinic is never cut off at a
 * row limit.
 *
 * - The period is whole clinic days: `queueDate` within the last `days` queue days of the entry's
 *   own location (04:00 to 04:00 in its timezone, the same rule as `getLocationQueueDate`).
 * - A visit's call time is read from the audit trail, which records every status change made at
 *   the desk (pinned by `insights/audit-contract.test.ts`): the first move to IN_PROGRESS since
 *   the entry was last WAITING, NOTIFIED or NO_SHOW. So an undone Start doesn't count, a no-show
 *   is called when they are next seen (time away is wait, not visit), and reopening a completed
 *   visit isn't a new call.
 * - Wait (join to call) and service (call to done) are summed over the same visits: completed,
 *   with a completion time and a recorded call (`timedVisits`). The call always precedes the
 *   completion, so neither duration is negative.
 * - Days are closed out lazily (`expireStaleEntries`), so an entry still active on an earlier
 *   queue day is counted as EXPIRED, which is what it becomes when the desk next opens.
 */
export async function fetchInsightTotals(
  db: Pick<PrismaClient, "$queryRaw">,
  { organizationId, locationId, days, now = new Date() }: Scope,
): Promise<InsightTotals> {
  const oneLocation = locationId ? Prisma.sql`AND l.id = ${locationId}` : Prisma.empty;
  const rows = await db.$queryRaw<InsightTotals[]>`
    WITH scope AS (
      SELECT
        l.id,
        ((${now.toISOString()}::timestamptz - make_interval(hours => ${QUEUE_DAY_START_HOUR}::int))
          AT TIME ZONE l.timezone)::date AS today
      FROM "ServiceLocation" l
      WHERE l."organizationId" = ${organizationId} AND l."deletedAt" IS NULL ${oneLocation}
    ),
    entries AS (
      SELECT
        e."entryType",
        CASE
          WHEN e.status IN ('WAITING', 'NOTIFIED', 'IN_PROGRESS') AND e."queueDate" < s.today THEN 'EXPIRED'
          ELSE e.status::text
        END AS status,
        e."createdAt",
        e."completedAt",
        visit."calledAt"
      FROM "QueueEntry" e
      JOIN scope s ON s.id = e."locationId"
      LEFT JOIN LATERAL (
        SELECT min(a."createdAt") AS "calledAt"
        FROM "AuditLog" a
        WHERE a."entityType" = 'QueueEntry'
          AND a."entityId" = e.id
          AND a.metadata->>'to' = 'IN_PROGRESS'
          AND e.status = 'COMPLETED'
          AND e."completedAt" IS NOT NULL
          AND a."createdAt" > COALESCE(
            (
              SELECT max(back."createdAt")
              FROM "AuditLog" back
              WHERE back."entityType" = 'QueueEntry'
                AND back."entityId" = e.id
                AND back.metadata->>'to' IN ('WAITING', 'NOTIFIED', 'NO_SHOW')
            ),
            '-infinity'::timestamp
          )
      ) visit ON true
      WHERE e."queueDate" BETWEEN s.today - (${days}::int - 1) AND s.today
    )
    SELECT
      count(*)::int AS "totalEntries",
      count(*) FILTER (WHERE status = 'COMPLETED')::int AS "totalServed",
      count(*) FILTER (WHERE "entryType" = 'WALK_IN')::int AS "walkInCount",
      count(*) FILTER (WHERE "entryType" = 'ONLINE')::int AS "onlineCount",
      count(*) FILTER (WHERE status = 'NO_SHOW')::int AS "noShowCount",
      count(*) FILTER (WHERE status = 'CANCELLED')::int AS "cancelledCount",
      count(*) FILTER (WHERE status = 'EXPIRED')::int AS "expiredCount",
      count(*) FILTER (WHERE status IN ('WAITING', 'NOTIFIED', 'IN_PROGRESS'))::int AS "activeCount",
      count("calledAt")::int AS "timedVisits",
      COALESCE(sum(extract(epoch FROM "calledAt" - "createdAt")), 0)::float8 AS "waitSeconds",
      COALESCE(sum(extract(epoch FROM "completedAt" - "calledAt")), 0)::float8 AS "serviceSeconds"
    FROM entries
  `;
  const [totals] = rows;
  // An aggregate without GROUP BY always returns one row, even over no entries.
  if (!totals) throw new Error("Insights aggregate returned no row");
  return totals;
}
