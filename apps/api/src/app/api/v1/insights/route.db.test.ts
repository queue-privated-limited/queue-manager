import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../../../../generated/prisma/client";
import { signAccessToken } from "@/lib/auth/jwt";
import * as prismaModule from "@/lib/prisma";
import { resetRateLimiterForTests } from "@/lib/rate-limit";
import { GET as insightsGet } from "./route";

/**
 * QM-69: the Insights numbers against a real Postgres, checked against hand-computed fixtures.
 * The numbers are aggregated in SQL, so a mocked client can't check them. Runs only when
 * TEST_DATABASE_URL names a migrated database (CI sets it); the test adds and removes its own rows.
 */
const url = process.env.TEST_DATABASE_URL;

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
  let ownerToken: string;
  let bigOwnerToken: string;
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

    ownerToken = (await signAccessToken({ sub: id("owner"), email: "owner@qm69.example", role: "SERVICE_PROVIDER", organizationId: id("org") })).token;
    bigOwnerToken = (await signAccessToken({ sub: id("bigowner"), email: "big@qm69.example", role: "SERVICE_PROVIDER", organizationId: id("big") })).token;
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
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue(db);
  });

  async function insights(query: string, bearer = ownerToken) {
    const res = await insightsGet(
      new Request(`http://localhost/api/v1/insights?${query}`, { headers: { Authorization: `Bearer ${bearer}` } }),
    );
    expect(res.status).toBe(200);
    return (await res.json()).insights;
  }

  it("matches the hand-computed numbers for one clinic over its last 7 clinic days", async () => {
    expect(await insights(`range=7d&locationId=${id("mumbai")}`)).toEqual({
      range: "7d",
      locationId: id("mumbai"),
      // c1-c7, n1, x1, e1, s1, w1, p1, n2. Not old1 (clinic day 30 Nov).
      totalEntries: 14,
      totalServed: 7,
      onlineCount: 8,
      walkInCount: 6,
      noShowCount: 2,
      cancelledCount: 1,
      // e1, and s1: still WAITING on yesterday's clinic day, so it is over, not "in the queue now".
      expiredCount: 2,
      activeCount: 2,
      // 2 no-shows of the 9 served or marked no-show (7 + 2); not of all 14.
      noShowRate: 0.2222,
      // c1, c2, c4, c5, c7. c3 has no recorded call, c6 no completion time.
      timedVisitCount: 5,
      // Joining to being called: (10 + 30 + 5 + 45 + 40) / 5.
      avgWaitMinutes: 26,
      // Being called to completed: (15 + 30 + 5 + 10 + 10) / 5.
      avgServiceMinutes: 14,
    });
  });

  it("uses each location's own clinic day when adding up all locations", async () => {
    const all = await insights("range=7d");
    // Mumbai's 14 plus New York's 30 Nov entry; nothing from the deleted location or another
    // clinic. 2 no-shows of 10.
    expect(all).toMatchObject({ locationId: null, totalEntries: 15, totalServed: 8, walkInCount: 7, onlineCount: 8, noShowRate: 0.2 });
  });

  it("covers 30 clinic days for the 30d range", async () => {
    // Adds old1 (30 Nov); old2 (2 Nov) is outside 8 Nov to 7 Dec.
    expect(await insights(`range=30d&locationId=${id("mumbai")}`)).toMatchObject({ totalEntries: 15, totalServed: 8, noShowRate: 0.2 });
  });

  it("counts every entry in a busy period, not only the newest 5000", async () => {
    expect(await insights("range=7d", bigOwnerToken)).toMatchObject({
      totalEntries: 5100,
      totalServed: 5000,
      noShowCount: 100,
      noShowRate: 0.0196,
      avgWaitMinutes: null,
      avgServiceMinutes: null,
    });
  });
});
