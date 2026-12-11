import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Prisma, PrismaClient, type QueueStatus } from "../../../generated/prisma/client";
import { QUEUE_DAY_START_HOUR } from "../queue/date";
import { testDatabaseUrl } from "@/test/testDatabase";
import { backfillVisitStarts } from "@/test/visitStartBackfill";
import type { InsightTotals } from "./compute";
import { fetchInsightTotals } from "./query";

/**
 * QM-89: the stored call time Insights reads, `QueueEntry.visitStartedAt`, against a real Postgres.
 * - The trigger keeps it on every status change, whichever code makes the change.
 * - The migration's backfill gives past visits the call times QM-69 derived from the audit
 *   history, so Insights shows the same numbers before and after the change.
 * Runs only when TEST_DATABASE_URL names a migrated database whose name contains "test"; the test
 * adds and removes its own rows.
 */
const url = testDatabaseUrl();

const NOW = new Date("2026-12-07T06:00:00.000Z"); // 11:30 on 7 Dec in India
const run = `qm89${Date.now().toString(36)}`;
const id = (name: string) => `${run}_${name}`;
/** Minutes after 10:30 India time on Sat 5 Dec. */
const at = (minutes: number) => new Date(Date.parse("2026-12-05T05:00:00.000Z") + minutes * 60_000);

/**
 * The QM-69 query as it was before QM-89 (scoped to one location by id), which took the call time
 * from the audit trail: the first move to IN_PROGRESS since the entry was last moved to WAITING,
 * NOTIFIED or NO_SHOW. The reference the backfilled numbers must match.
 */
async function fetchAuditDerivedTotals(db: PrismaClient, locationId: string, days: number): Promise<InsightTotals> {
  const [totals] = await db.$queryRaw<InsightTotals[]>`
    WITH scope AS (
      SELECT
        l.id,
        ((${NOW.toISOString()}::timestamptz - make_interval(hours => ${QUEUE_DAY_START_HOUR}::int))
          AT TIME ZONE l.timezone)::date AS today
      FROM "ServiceLocation" l
      WHERE l.id = ${locationId}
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
  return totals!;
}

describe.skipIf(!url)("QueueEntry.visitStartedAt against Postgres (QM-89)", () => {
  let db: PrismaClient;
  let token = 0;

  async function addEntry(name: string, status: QueueStatus, data: Partial<Prisma.QueueEntryUncheckedCreateInput> = {}) {
    token += 1;
    return db.queueEntry.create({
      data: {
        id: id(name),
        locationId: id("clinic"),
        patientName: "Test Patient",
        phoneNumber: "",
        tokenNumber: token,
        queueDate: new Date("2026-12-05T00:00:00.000Z"),
        entryType: "WALK_IN",
        status,
        createdAt: at(0),
        ...data,
      },
    });
  }

  beforeAll(async () => {
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    await db.organization.create({ data: { id: id("org"), name: "QM-89 Clinic", slug: id("org") } });
    await db.serviceLocation.createMany({
      data: [
        { id: id("clinic"), organizationId: id("org"), name: "Clinic", timezone: "Asia/Kolkata" },
        { id: id("desk"), organizationId: id("org"), name: "Desk", timezone: "Asia/Kolkata" },
      ],
    });
  });

  afterAll(async () => {
    await db.auditLog.deleteMany({ where: { entityId: { startsWith: run } } });
    await db.queueEntry.deleteMany({ where: { id: { startsWith: run } } });
    await db.serviceLocation.deleteMany({ where: { id: { startsWith: run } } });
    await db.organization.deleteMany({ where: { id: { startsWith: run } } });
    await db.$disconnect();
  });

  describe("kept by the database on every status change", () => {
    // At a location of their own, so the Insights comparison below sees only its fixtures.
    const addDeskEntry = (name: string) => addEntry(name, "WAITING", { locationId: id("desk") });

    /** Moves the entry and returns its visitStartedAt with the database clock just before and after. */
    async function move(entryId: string, status: QueueStatus) {
      // As a UTC timestamp, the column's type: the driver reads a timestamptz's wall time as UTC.
      const clock = async () =>
        (await db.$queryRaw<[{ now: Date }]>`SELECT clock_timestamp() AT TIME ZONE 'UTC' AS now`)[0].now.getTime();
      const before = await clock();
      // Through a plain update, as any code path would: no audit row, no app logic.
      const { visitStartedAt } = await db.queueEntry.update({ where: { id: entryId }, data: { status }, select: { visitStartedAt: true } });
      const after = await clock();
      return { visitStartedAt, before, after };
    }
    /** Stored at millisecond precision, so it may round up to 1 ms past `after`. */
    const stampedDuring = (m: { visitStartedAt: Date | null; before: number; after: number }) => {
      expect(m.visitStartedAt).not.toBeNull();
      expect(m.visitStartedAt!.getTime()).toBeGreaterThanOrEqual(m.before - 1);
      expect(m.visitStartedAt!.getTime()).toBeLessThanOrEqual(m.after + 1);
    };

    it("starts at the call, from WAITING or NOTIFIED", async () => {
      await addDeskEntry("t-waiting");
      stampedDuring(await move(id("t-waiting"), "IN_PROGRESS"));
      await addDeskEntry("t-notified");
      expect((await move(id("t-notified"), "NOTIFIED")).visitStartedAt).toBeNull();
      stampedDuring(await move(id("t-notified"), "IN_PROGRESS"));
    });

    it("times a patient called, marked no-show and called again from the later call", async () => {
      await addDeskEntry("t-noshow");
      const first = await move(id("t-noshow"), "IN_PROGRESS");
      expect((await move(id("t-noshow"), "NO_SHOW")).visitStartedAt).toBeNull();
      const again = await move(id("t-noshow"), "IN_PROGRESS");
      stampedDuring(again);
      expect(again.visitStartedAt!.getTime()).toBeGreaterThan(first.visitStartedAt!.getTime());
      expect((await move(id("t-noshow"), "COMPLETED")).visitStartedAt).toEqual(again.visitStartedAt);
    });

    it("times a no-show brought back into the line from their next call", async () => {
      await addDeskEntry("t-back");
      await move(id("t-back"), "NO_SHOW");
      expect((await move(id("t-back"), "WAITING")).visitStartedAt).toBeNull();
      stampedDuring(await move(id("t-back"), "IN_PROGRESS"));
    });

    it("times an undone Start from the next call", async () => {
      await addDeskEntry("t-undo");
      await move(id("t-undo"), "IN_PROGRESS");
      expect((await move(id("t-undo"), "WAITING")).visitStartedAt).toBeNull();
      const next = await move(id("t-undo"), "IN_PROGRESS");
      stampedDuring(next);
      expect((await move(id("t-undo"), "COMPLETED")).visitStartedAt).toEqual(next.visitStartedAt);
    });

    it("keeps the call when a completed visit is reopened and completed again", async () => {
      await addDeskEntry("t-reopen");
      const call = await move(id("t-reopen"), "IN_PROGRESS");
      await move(id("t-reopen"), "COMPLETED");
      expect((await move(id("t-reopen"), "IN_PROGRESS")).visitStartedAt).toEqual(call.visitStartedAt);
      expect((await move(id("t-reopen"), "COMPLETED")).visitStartedAt).toEqual(call.visitStartedAt);
    });

    it("stores UTC whatever the session's timezone", async () => {
      const { id: entryId } = await addDeskEntry("t-zone");
      const before = Date.now();
      const visitStartedAt = await db.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL TIME ZONE 'Pacific/Chatham'`);
        return (await tx.queueEntry.update({ where: { id: entryId }, data: { status: "IN_PROGRESS" } })).visitStartedAt;
      });
      // Against the test's own clock, not a database expression; any zone offset is hours.
      expect(Math.abs(visitStartedAt!.getTime() - (before + Date.now()) / 2)).toBeLessThan(60_000);
    });

    it("leaves it alone on writes that don't change the status", async () => {
      const { id: entryId } = await addDeskEntry("t-other");
      const call = await move(entryId, "IN_PROGRESS");
      await db.queueEntry.update({ where: { id: entryId }, data: { status: "IN_PROGRESS", notes: "seen" } });
      const { visitStartedAt } = await db.queueEntry.findUniqueOrThrow({ where: { id: entryId } });
      expect(visitStartedAt).toEqual(call.visitStartedAt);
    });
  });

  describe("backfilled for past visits from the audit history", () => {
    type Move = [minutes: number, from: QueueStatus, to: QueueStatus];
    const histories: Array<{ name: string; status: QueueStatus; createdAt?: number; completedAt?: number; moves: Move[]; expected: number | null }> = [
      { name: "b-plain", status: "COMPLETED", completedAt: 25, moves: [[10, "WAITING", "IN_PROGRESS"], [25, "IN_PROGRESS", "COMPLETED"]], expected: 10 },
      {
        name: "b-undo-reopen",
        status: "COMPLETED",
        completedAt: 60,
        moves: [[20, "NOTIFIED", "IN_PROGRESS"], [21, "IN_PROGRESS", "NOTIFIED"], [30, "NOTIFIED", "IN_PROGRESS"], [50, "IN_PROGRESS", "COMPLETED"], [52, "COMPLETED", "IN_PROGRESS"], [60, "IN_PROGRESS", "COMPLETED"]],
        expected: 30,
      },
      { name: "b-none", status: "COMPLETED", completedAt: 40, moves: [], expected: null },
      { name: "b-missed-seen", status: "COMPLETED", completedAt: 55, moves: [[15, "WAITING", "NO_SHOW"], [45, "NO_SHOW", "IN_PROGRESS"]], expected: 45 },
      { name: "b-no-completion", status: "COMPLETED", moves: [[10, "WAITING", "IN_PROGRESS"]], expected: 10 },
      {
        name: "b-undo-missed",
        status: "COMPLETED",
        completedAt: 50,
        moves: [[5, "WAITING", "IN_PROGRESS"], [6, "IN_PROGRESS", "WAITING"], [20, "WAITING", "NO_SHOW"], [40, "NO_SHOW", "IN_PROGRESS"]],
        expected: 40,
      },
      {
        name: "b-called-missed-called",
        status: "COMPLETED",
        createdAt: -60,
        completedAt: 40,
        moves: [[-30, "WAITING", "IN_PROGRESS"], [-25, "IN_PROGRESS", "NO_SHOW"], [30, "NO_SHOW", "IN_PROGRESS"]],
        expected: 30,
      },
      { name: "b-end-of-line", status: "COMPLETED", completedAt: 80, moves: [[10, "WAITING", "NO_SHOW"], [50, "NO_SHOW", "WAITING"], [70, "WAITING", "IN_PROGRESS"]], expected: 70 },
      // Not served: in no average either way, and stored as the trigger would have left them.
      { name: "b-with-doctor", status: "IN_PROGRESS", moves: [[12, "WAITING", "IN_PROGRESS"]], expected: 12 },
      { name: "b-missed", status: "NO_SHOW", moves: [[12, "WAITING", "IN_PROGRESS"], [14, "IN_PROGRESS", "NO_SHOW"]], expected: null },
      { name: "b-undone", status: "WAITING", moves: [[12, "WAITING", "IN_PROGRESS"], [13, "IN_PROGRESS", "WAITING"]], expected: null },
      { name: "b-removed", status: "CANCELLED", moves: [[12, "WAITING", "IN_PROGRESS"], [14, "IN_PROGRESS", "CANCELLED"]], expected: 12 },
    ];

    beforeAll(async () => {
      for (const h of histories) {
        await addEntry(h.name, h.status, {
          createdAt: at(h.createdAt ?? 0),
          completedAt: h.completedAt === undefined ? null : at(h.completedAt),
        });
        await db.auditLog.createMany({
          data: h.moves.map(([minutes, from, to]) => ({
            action: "QUEUE_STATUS_UPDATED",
            entityType: "QueueEntry",
            entityId: id(h.name),
            metadata: { from, to },
            createdAt: at(minutes),
          })),
        });
      }
      await backfillVisitStarts(db, run);
    });

    it("gives Insights the numbers it derived from the audit history, then keeps them without it", async () => {
      const scope = { organizationId: id("org"), locationId: id("clinic"), days: 7, now: NOW };
      const before = await fetchAuditDerivedTotals(db, id("clinic"), 7);
      // Six timed visits (served, with a completion time and a recorded call), so the comparison
      // isn't between two empty sums.
      expect(before.timedVisits).toBe(6);
      expect(await fetchInsightTotals(db, scope)).toEqual(before);

      await db.auditLog.deleteMany({ where: { entityId: { startsWith: run } } });
      expect(await fetchInsightTotals(db, scope)).toEqual(before);
    });

    it("stores each entry's call the way the trigger keeps it", async () => {
      const rows = await db.queueEntry.findMany({
        where: { id: { in: histories.map((h) => id(h.name)) } },
        select: { id: true, visitStartedAt: true },
      });
      const stored = Object.fromEntries(rows.map((r) => [r.id, r.visitStartedAt]));
      for (const h of histories) {
        expect({ name: h.name, visitStartedAt: stored[id(h.name)] }).toEqual({
          name: h.name,
          visitStartedAt: h.expected === null ? null : at(h.expected),
        });
      }
    });

    // QM-170: a suite seeding thousands of rows ran past the 5 s interactive transaction limit on a
    // busy machine. A client whose default limit is 1 ms makes that expiry certain here, without a
    // slow machine, unless the helper sets its own limit instead of relying on the client's default.
    it("does not depend on finishing within the interactive transaction time limit (QM-170)", async () => {
      const hurried = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }), transactionOptions: { timeout: 1 } });
      try {
        await addEntry("slow", "COMPLETED", { completedAt: at(25) });
        await db.auditLog.create({
          data: { action: "QUEUE_CALLED_NEXT", entityType: "QueueEntry", entityId: id("slow"), metadata: { from: "WAITING", to: "IN_PROGRESS" }, createdAt: at(10) },
        });

        await backfillVisitStarts(hurried, id("slow"));

        const row = await db.queueEntry.findUniqueOrThrow({ where: { id: id("slow") }, select: { visitStartedAt: true } });
        expect(row.visitStartedAt).toEqual(at(10));
      } finally {
        await hurried.$disconnect();
      }
    });
  });
});

// A missing database must not look like a pass in CI.
it.runIf(Boolean(process.env.CI) && !url)("has a database to test against in CI", () => {
  expect.fail("TEST_DATABASE_URL is not set, so the visit start database tests did not run");
});
