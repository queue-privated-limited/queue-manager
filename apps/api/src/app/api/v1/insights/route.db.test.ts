import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../../../../generated/prisma/client";
import { signAccessToken } from "@/lib/auth/jwt";
import * as prismaModule from "@/lib/prisma";
import { resetRateLimiterForTests } from "@/lib/rate-limit";
import { testDatabaseUrl } from "@/test/testDatabase";
import { backfillVisitStarts } from "@/test/visitStartBackfill";
import { GET as insightsGet } from "./route";

/**
 * QM-69: the Insights numbers against a real Postgres, checked against hand-computed fixtures.
 * The numbers are aggregated in SQL, so a mocked client can't check them. Runs only when
 * TEST_DATABASE_URL names a migrated database whose name contains "test"; the test adds and
 * removes its own rows. CI sets it, and fails if it is missing instead of skipping.
 *
 * The fixtures are written as past visits were: rows plus their status-change audit history, with
 * call times filled in by the QM-89 migration's backfill. So the hand-computed numbers below, which
 * QM-69 read from the audit history, also show that the backfill kept every past visit's times.
 */
const url = testDatabaseUrl();

// 11:30 on Mon 7 Dec in India (queue day 7 Dec); 01:00 on 7 Dec in New York, before the 04:00
// day start, so the New York queue day is still 6 Dec.
const NOW = new Date("2026-12-07T06:00:00.000Z");
const run = `qm69${Date.now().toString(36)}`;
const id = (name: string) => `${run}_${name}`;
const day = (d: string) => new Date(`${d}T00:00:00.000Z`);
/** Minutes after 10:30 India time on Sat 5 Dec. */
const at = (minutes: number) => new Date(Date.parse("2026-12-05T05:00:00.000Z") + minutes * 60_000);

describe.skipIf(!url)("GET /api/v1/insights against Postgres (QM-69)", () => {
  let db: PrismaClient;
  let token = 0;

  type EntryInput = {
    name: string;
    location: string;
    queueDate: string;
    entryType: "ONLINE" | "WALK_IN";
    status: "WAITING" | "NOTIFIED" | "IN_PROGRESS" | "COMPLETED" | "NO_SHOW" | "CANCELLED" | "EXPIRED";
    createdAt?: Date;
    completedAt?: Date;
    anonymized?: boolean;
    /** Audited status changes: [minutes, from, to]. */
    moves?: Array<[number, string, string]>;
  };

  async function addEntry(e: EntryInput) {
    token += 1;
    await db.queueEntry.create({
      data: {
        id: id(e.name),
        locationId: id(e.location),
        patientName: e.anonymized ? "Deleted user" : "Test Patient",
        phoneNumber: "",
        tokenNumber: token,
        queueDate: day(e.queueDate),
        entryType: e.entryType,
        status: e.status,
        createdAt: e.createdAt ?? at(0),
        completedAt: e.completedAt ?? null,
        anonymizedAt: e.anonymized ? NOW : null,
      },
    });
    for (const [minutes, from, to] of e.moves ?? []) {
      await db.auditLog.create({
        data: {
          action: from === "COMPLETED" || to === "WAITING" ? "QUEUE_STATUS_REVERSED" : to === "IN_PROGRESS" ? "QUEUE_CALLED_NEXT" : "QUEUE_STATUS_UPDATED",
          entityType: "QueueEntry",
          entityId: id(e.name),
          metadata: { locationId: id(e.location), from, to },
          createdAt: at(minutes),
        },
      });
    }
  }

  beforeAll(async () => {
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });

    await db.organization.createMany({
      data: [
        { id: id("org"), name: "QM-69 Clinic", slug: id("org") },
        { id: id("big"), name: "QM-69 Busy Clinic", slug: id("big") },
      ],
    });
    await db.user.createMany({
      data: [
        { id: id("owner"), name: "Owner", email: `${id("owner")}@qm69.example`, passwordHash: "x", role: "SERVICE_PROVIDER" },
        { id: id("bigowner"), name: "Owner", email: `${id("bigowner")}@qm69.example`, passwordHash: "x", role: "SERVICE_PROVIDER" },
      ],
    });
    await db.serviceLocation.createMany({
      data: [
        { id: id("mumbai"), organizationId: id("org"), name: "Mumbai", timezone: "Asia/Kolkata" },
        { id: id("newyork"), organizationId: id("org"), name: "New York", timezone: "America/New_York" },
        { id: id("gone"), organizationId: id("org"), name: "Deleted", timezone: "Asia/Kolkata", deletedAt: NOW },
        { id: id("busy"), organizationId: id("big"), name: "Busy", timezone: "Asia/Kolkata" },
      ],
    });

    const mumbai = { location: "mumbai", queueDate: "2026-12-05" } as const;
    // Called at +10 from the line, done at +25: waited 10 min, 15 min visit.
    await addEntry({ ...mumbai, name: "c1", entryType: "ONLINE", status: "COMPLETED", completedAt: at(25), moves: [[10, "WAITING", "IN_PROGRESS"], [25, "IN_PROGRESS", "COMPLETED"]] });
    // Called at +20, Start undone, called again at +30, done at +50, reopened at +52, done at +60:
    // waited 30 min (to the call that began the visit), 30 min visit (reopening is not a new call).
    await addEntry({
      ...mumbai,
      name: "c2",
      entryType: "WALK_IN",
      status: "COMPLETED",
      completedAt: at(60),
      moves: [
        [20, "NOTIFIED", "IN_PROGRESS"],
        [21, "IN_PROGRESS", "NOTIFIED"],
        [30, "NOTIFIED", "IN_PROGRESS"],
        [50, "IN_PROGRESS", "COMPLETED"],
        [52, "COMPLETED", "IN_PROGRESS"],
        [60, "IN_PROGRESS", "COMPLETED"],
      ],
    });
    // Completed with no recorded call (seeded history): served, but in neither average.
    await addEntry({ ...mumbai, name: "c3", entryType: "ONLINE", status: "COMPLETED", completedAt: at(40) });
    // The visitor deleted their account: the anonymized row still counts. 5 min wait, 5 min visit.
    await addEntry({ ...mumbai, name: "c4", entryType: "ONLINE", status: "COMPLETED", completedAt: at(10), anonymized: true, moves: [[5, "WAITING", "IN_PROGRESS"]] });
    // Marked missed, then seen when they turned up at +45, done at +55: waited 45 min, 10 min visit.
    await addEntry({ ...mumbai, name: "c5", entryType: "WALK_IN", status: "COMPLETED", completedAt: at(55), moves: [[15, "WAITING", "NO_SHOW"], [45, "NO_SHOW", "IN_PROGRESS"]] });
    // Completed with no completion time on record: served, but there is no visit to time.
    await addEntry({ ...mumbai, name: "c6", entryType: "ONLINE", status: "COMPLETED", moves: [[10, "WAITING", "IN_PROGRESS"]] });
    // Start tapped at +5 and undone, marked missed at +20, seen at +40 when they turned up, done
    // at +50: waited 40 min (the undone Start is not the call), 10 min visit.
    await addEntry({
      ...mumbai,
      name: "c7",
      entryType: "WALK_IN",
      status: "COMPLETED",
      completedAt: at(50),
      moves: [
        [5, "WAITING", "IN_PROGRESS"],
        [6, "IN_PROGRESS", "WAITING"],
        [20, "WAITING", "NO_SHOW"],
        [40, "NO_SHOW", "IN_PROGRESS"],
      ],
    });
    // Joined 09:30, called 10:00, marked no-show 10:05, back with the doctor 11:00, done 11:10:
    // the patient was away in between, so the call is 11:00. Waited 90 min, 10 min visit.
    await addEntry({
      ...mumbai,
      name: "c8",
      entryType: "ONLINE",
      status: "COMPLETED",
      createdAt: at(-60),
      completedAt: at(40),
      moves: [
        [-30, "WAITING", "IN_PROGRESS"],
        [-25, "IN_PROGRESS", "NO_SHOW"],
        [30, "NO_SHOW", "IN_PROGRESS"],
      ],
    });
    // Missed at +10, brought back at +50 with a new token at the end of the line, called at +70,
    // done at +80: waited 70 min from joining, 10 min visit.
    await addEntry({
      ...mumbai,
      name: "c9",
      entryType: "WALK_IN",
      status: "COMPLETED",
      completedAt: at(80),
      moves: [
        [10, "WAITING", "NO_SHOW"],
        [50, "NO_SHOW", "WAITING"],
        [70, "WAITING", "IN_PROGRESS"],
      ],
    });
    // Yesterday's clinic day, never closed out because nobody has opened the desk since.
    await addEntry({ location: "mumbai", queueDate: "2026-12-06", name: "s1", entryType: "ONLINE", status: "WAITING", createdAt: new Date("2026-12-06T05:00:00.000Z") });
    await addEntry({ ...mumbai, name: "n1", entryType: "WALK_IN", status: "NO_SHOW" });
    await addEntry({ ...mumbai, name: "x1", entryType: "ONLINE", status: "CANCELLED" });
    await addEntry({ ...mumbai, name: "e1", entryType: "ONLINE", status: "EXPIRED" });
    // Today: one waiting, one with the doctor (called, but not a finished visit).
    await addEntry({ location: "mumbai", queueDate: "2026-12-07", name: "w1", entryType: "WALK_IN", status: "WAITING", createdAt: new Date("2026-12-07T05:00:00.000Z") });
    await addEntry({ location: "mumbai", queueDate: "2026-12-07", name: "p1", entryType: "ONLINE", status: "IN_PROGRESS", createdAt: new Date("2026-12-07T05:00:00.000Z"), moves: [[2900, "WAITING", "IN_PROGRESS"]] });
    // First day of the 7 clinic days (1 Dec), taken at 04:05 India time.
    await addEntry({ location: "mumbai", queueDate: "2026-12-01", name: "n2", entryType: "WALK_IN", status: "NO_SHOW", createdAt: new Date("2026-11-30T22:35:00.000Z") });
    // Clinic day 30 Nov, taken at 00:30 on 1 Dec India time: 8 clinic days ago, yet inside the
    // last 7 x 24 hours.
    await addEntry({ location: "mumbai", queueDate: "2026-11-30", name: "old1", entryType: "ONLINE", status: "COMPLETED", createdAt: new Date("2026-11-30T19:00:00.000Z"), completedAt: new Date("2026-11-30T19:30:00.000Z") });
    // Clinic day 2 Nov, taken at 00:30 on 3 Nov India time: outside the last 30 clinic days
    // (8 Nov to 7 Dec) and outside the last 30 x 24 hours.
    await addEntry({ location: "mumbai", queueDate: "2026-11-02", name: "old2", entryType: "ONLINE", status: "COMPLETED", createdAt: new Date("2026-11-02T19:00:00.000Z"), completedAt: new Date("2026-11-02T19:30:00.000Z") });
    // New York's 7 clinic days are 30 Nov to 6 Dec, so its 30 Nov entry is in range and an
    // entry dated 7 Dec there cannot exist yet.
    await addEntry({ location: "newyork", queueDate: "2026-11-30", name: "ny1", entryType: "WALK_IN", status: "COMPLETED", createdAt: new Date("2026-11-30T15:00:00.000Z"), completedAt: new Date("2026-11-30T15:30:00.000Z") });
    await addEntry({ location: "gone", queueDate: "2026-12-05", name: "gone1", entryType: "ONLINE", status: "COMPLETED", completedAt: at(30) });

    await db.queueEntry.createMany({
      data: Array.from({ length: 5100 }, (_, i) => ({
        id: id(`busy${i}`),
        locationId: id("busy"),
        patientName: "Test Patient",
        phoneNumber: "",
        tokenNumber: i + 1,
        queueDate: day("2026-12-06"),
        entryType: "WALK_IN" as const,
        status: i < 5000 ? ("COMPLETED" as const) : ("NO_SHOW" as const),
        createdAt: new Date("2026-12-06T05:00:00.000Z"),
        completedAt: i < 5000 ? new Date("2026-12-06T05:20:00.000Z") : null,
      })),
    });

    await backfillVisitStarts(db, run);
  }, 60_000);

  afterAll(async () => {
    vi.useRealTimers();
    await db.auditLog.deleteMany({ where: { OR: [{ entityId: { startsWith: run } }, { actorId: { startsWith: run } }] } });
    await db.queueEntry.deleteMany({ where: { id: { startsWith: run } } });
    await db.serviceLocation.deleteMany({ where: { id: { startsWith: run } } });
    await db.organization.deleteMany({ where: { id: { startsWith: run } } });
    await db.user.deleteMany({ where: { id: { startsWith: run } } });
    await db.$disconnect();
  }, 60_000);

  beforeEach(() => {
    vi.restoreAllMocks();
    resetRateLimiterForTests();
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue(db);
  });

  /** The Insights response for the Mumbai/New York clinic's owner (or the busy clinic's) at `now`. */
  async function insights(query: string, { now = NOW, org = "org", owner = "owner" } = {}) {
    vi.useFakeTimers({ toFake: ["Date"], now });
    const { token: bearer } = await signAccessToken({
      sub: id(owner),
      email: `${owner}@qm69.example`,
      role: "SERVICE_PROVIDER",
      organizationId: id(org),
    });
    const res = await insightsGet(
      new Request(`http://localhost/api/v1/insights?${query}`, { headers: { Authorization: `Bearer ${bearer}` } }),
    );
    expect(res.status).toBe(200);
    return (await res.json()).insights;
  }

  // Mumbai over 1 to 7 Dec: c1-c9, n1, x1, e1, s1, w1, p1, n2. Not old1 (clinic day 30 Nov).
  const MUMBAI_7D = {
    range: "7d",
    locationId: id("mumbai"),
    totalEntries: 16,
    totalServed: 9,
    // c1, c3, c4, c6, c8, x1, e1, s1, p1.
    onlineCount: 9,
    // c2, c5, c7, c9, n1, w1, n2.
    walkInCount: 7,
    noShowCount: 2,
    cancelledCount: 1,
    // e1, and s1: still WAITING on yesterday's clinic day, so it is over, not "in the queue now".
    expiredCount: 2,
    // w1 and p1.
    activeCount: 2,
    // 2 no-shows of the 11 served or marked no-show (9 + 2); not of all 16.
    noShowRate: 0.1818,
    // c1, c2, c4, c5, c7, c8, c9. c3 has no recorded call, c6 no completion time.
    timedVisitCount: 7,
    // Joining to being called: (10 + 30 + 5 + 45 + 40 + 90 + 70) / 7 = 41.43.
    avgWaitMinutes: 41.4,
    // Being called to completed: (15 + 30 + 5 + 10 + 10 + 10 + 10) / 7 = 12.86.
    avgServiceMinutes: 12.9,
  };

  it("matches the hand-computed numbers for one clinic over its last 7 clinic days", async () => {
    expect(await insights(`range=7d&locationId=${id("mumbai")}`)).toEqual(MUMBAI_7D);
  });

  it("keeps the clinic day until 04:00: at 03:59 on 8 Dec it is still 7 Dec", async () => {
    const now = new Date("2026-12-07T22:29:00.000Z"); // 03:59 India time on 8 Dec
    expect(await insights(`range=7d&locationId=${id("mumbai")}`, { now })).toEqual(MUMBAI_7D);
  });

  it("moves to the next clinic day at 04:00: at 04:01 on 8 Dec the period is 2 to 8 Dec", async () => {
    const now = new Date("2026-12-07T22:31:00.000Z"); // 04:01 India time on 8 Dec
    expect(await insights(`range=7d&locationId=${id("mumbai")}`, { now })).toEqual({
      ...MUMBAI_7D,
      // n2 (1 Dec, a walk-in no-show) has left the period.
      totalEntries: 15,
      walkInCount: 6,
      noShowCount: 1,
      // w1 and p1 were still active when 7 Dec ended: over, like s1.
      expiredCount: 4,
      activeCount: 0,
      // 1 no-show of 10.
      noShowRate: 0.1,
    });
  });

  it("uses each location's own clinic day when adding up all locations", async () => {
    // Mumbai's 16 plus New York's ny1: a walk-in served on 30 Nov, the first of New York's 7
    // days and outside Mumbai's. Nothing from the deleted location or the other clinic.
    expect(await insights("range=7d")).toEqual({
      ...MUMBAI_7D,
      locationId: null,
      totalEntries: 17,
      totalServed: 10,
      walkInCount: 8,
      expiredCount: 2,
      activeCount: 2,
      // 2 no-shows of 12.
      noShowRate: 0.1667,
    });
  });

  it("covers 30 clinic days for the 30d range", async () => {
    // 8 Nov to 7 Dec: adds old1 (30 Nov, online, served, no recorded call); old2 (2 Nov) is outside.
    expect(await insights(`range=30d&locationId=${id("mumbai")}`)).toEqual({
      ...MUMBAI_7D,
      range: "30d",
      totalEntries: 17,
      totalServed: 10,
      onlineCount: 10,
      // 2 no-shows of 12.
      noShowRate: 0.1667,
    });
  });

  it("counts every entry in a busy period, not only the newest 5000", async () => {
    expect(await insights("range=7d", { org: "big", owner: "bigowner" })).toEqual({
      range: "7d",
      locationId: null,
      totalEntries: 5100,
      totalServed: 5000,
      onlineCount: 0,
      walkInCount: 5100,
      noShowCount: 100,
      cancelledCount: 0,
      expiredCount: 0,
      activeCount: 0,
      // 100 of 5100.
      noShowRate: 0.0196,
      timedVisitCount: 0,
      avgWaitMinutes: null,
      avgServiceMinutes: null,
    });
  });

  // QM-89: last, since it deletes the fixtures' audit history.
  it("keeps every number when the audit history is deleted", async () => {
    await db.auditLog.deleteMany({ where: { entityId: { startsWith: run } } });
    expect(await insights(`range=7d&locationId=${id("mumbai")}`)).toEqual(MUMBAI_7D);
  });
});

// A missing database must not look like a pass in CI.
it.runIf(Boolean(process.env.CI) && !url)("has a database to test against in CI", () => {
  expect.fail("TEST_DATABASE_URL is not set, so the Insights database tests did not run");
});
