import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "../../../generated/prisma/client";
import { testDatabaseUrl } from "../../test/testDatabase";
import { getLocationQueueDate } from "../queue/date";
import { decodeLocationCursor, listLocations, type LocationListFilters } from "./list";

/**
 * QM-86: the clinic list against a real Postgres. The order is the database's collation and the
 * search is its ILIKE, neither of which the in-memory stand-in in list.test.ts can show. Runs
 * when TEST_DATABASE_URL names a migrated database whose name contains "test" (CI sets it); the
 * test adds and removes its own rows and only ever lists its own organisation, so other tests'
 * rows do not matter.
 */
const url = testDatabaseUrl();

// 13:30 on Mon 7 Dec in India (queue day 7 Dec); 03:00 in New York, before the 04:00 day start,
// so the New York queue day is still 6 Dec.
const NOW = new Date("2026-12-07T08:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;
const run = `qm86${Date.now().toString(36)}`;
const id = (name: string) => `${run}_${name}`;

/**
 * QM-179: the most database queries one test may send. They run one after another (every page is
 * one query, two with openOnly, which first reads the zones with a recent close), so a test's time
 * grows with their number. On a machine shared by several gates the paging test once took 5.4 s
 * for its 72 queries and failed vitest's 5 s limit, while most of those walked the same 30 rows at
 * sizes that showed nothing new. Holding each test to this budget keeps it well inside the limit.
 */
const QUERY_BUDGET = 40;

/** A client that counts every query it sends, so each test can be held to QUERY_BUDGET. */
function countingClient(connectionString: string | undefined) {
  const counter = { queries: 0 };
  const client = new PrismaClient({
    adapter: new PrismaPg({ connectionString }),
    log: [{ emit: "event", level: "query" }],
  });
  client.$on("query", () => {
    counter.queries += 1;
  });
  return { client, counter };
}

/** Mixed case, accents, other scripts, punctuation and exact duplicates. */
const NAMES = [
  "apollo clinic",
  "Apollo Clinic",
  "APOLLO CLINIC",
  "Apollo Clinic",
  "Élan Dental",
  "elan dental",
  "Elan Dental",
  "Ärzte Haus",
  "arzte haus",
  "Zen Care",
  "zen care",
  "Zen Care",
  "Ånäs Clinic",
  "डॉ. शर्मा क्लिनिक",
  "आरोग्य केंद्र",
  "डॉ. शर्मा क्लिनिक",
  "100% Care",
  "Care_Plus",
  "Back\\slash Clinic",
  "Care Plus",
  "1st Avenue Clinic",
  "  Leading Space Clinic",
  "o'brien & sons",
  "O'Brien & Sons",
];

// In CI a missing database is a broken pipeline, not a reason to pass without running.
it.runIf(!url && process.env.CI)("needs TEST_DATABASE_URL in CI", () => {
  throw new Error("TEST_DATABASE_URL is not set, so the database-backed clinic list test cannot run");
});

describe.skipIf(!url)("listLocations against Postgres (QM-86)", () => {
  let db: ReturnType<typeof countingClient>["client"];
  let counter: ReturnType<typeof countingClient>["counter"];
  const org = id("org");
  // The public list (QM-81: of an approved clinic).
  const base: LocationListFilters = { q: [], limit: 20, openOnly: false, organizationId: org, audience: "visitor" };

  /** The ids of the organisation's listed rows in the database's own ORDER BY. */
  async function databaseOrder(openOnlyIds?: Set<string>): Promise<string[]> {
    const rows = await db.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM "ServiceLocation"
      WHERE "organizationId" = ${org} AND "deletedAt" IS NULL
      ORDER BY name ASC, id ASC`;
    return rows.map((r) => r.id).filter((rowId) => !openOnlyIds || openOnlyIds.has(rowId));
  }

  async function walk(filters: LocationListFilters): Promise<{ ids: string[]; sizes: number[] }> {
    const ids: string[] = [];
    const sizes: number[] = [];
    let cursor: LocationListFilters["cursor"];
    for (let guard = 0; guard < 200; guard += 1) {
      const page = await listLocations(db, { ...filters, cursor }, NOW);
      ids.push(...page.locations.map((l) => l.id));
      sizes.push(page.locations.length);
      expect(page.hasMore).toBe(page.nextCursor !== null);
      if (!page.nextCursor) return { ids, sizes };
      cursor = decodeLocationCursor(page.nextCursor) ?? undefined;
      expect(cursor).toBeDefined();
    }
    throw new Error("paging did not end");
  }

  const todayIndia = getLocationQueueDate("Asia/Kolkata", NOW);
  const todayNewYork = getLocationQueueDate("America/New_York", NOW);
  // Open rows are the NAMES rows plus these three; the rest must never be listed with openOnly.
  const extra = [
    { key: "closed_ist", name: "Apollo Closed Today India", timezone: "Asia/Kolkata", closedOn: todayIndia },
    { key: "closed_ny", name: "Apollo Closed Today New York", timezone: "America/New_York", closedOn: todayNewYork },
    { key: "switched_off", name: "Apollo Switched Off", timezone: "Asia/Kolkata", isQueueOpen: false },
    { key: "deleted", name: "Apollo Deleted", timezone: "Asia/Kolkata", deletedAt: NOW },
    // Closed on the 6th: over in India (its day is the 7th), still today in New York (see above).
    { key: "open_ist_closed_6th", name: "Apollo Closed Yesterday India", timezone: "Asia/Kolkata", closedOn: todayNewYork },
    { key: "open_ny_closed_5th", name: "Apollo Closed Yesterday New York", timezone: "America/New_York", closedOn: new Date(todayNewYork.getTime() - DAY) },
    { key: "open_old_close", name: "Apollo Closed Last Month", timezone: "Asia/Kolkata", closedOn: new Date(todayIndia.getTime() - 30 * DAY) },
  ];
  const notOpen = new Set(["closed_ist", "closed_ny", "switched_off", "deleted"].map(id));

  beforeAll(async () => {
    expect(todayNewYork.getTime()).toBe(todayIndia.getTime() - DAY);
    ({ client: db, counter } = countingClient(url));
    await db.organization.create({ data: { id: org, name: "QM-86 Clinics", slug: org, reviewStatus: "APPROVED" } });
    await db.serviceLocation.createMany({
      data: [
        // Ids run against the name order, so the id tie-break is not the insertion order.
        ...NAMES.map((name, i) => ({
          id: id(`n${String(NAMES.length - i).padStart(2, "0")}`),
          organizationId: org,
          name,
          address: i % 3 === 0 ? "Aarey Road, Goregaon East" : i % 3 === 1 ? "Film City Road" : null,
        })),
        ...extra.map(({ key, ...row }) => ({ id: id(key), organizationId: org, address: null, ...row })),
      ],
    });
  }, 60_000);

  beforeEach(() => {
    counter.queries = 0;
  });

  afterEach(() => {
    expect(counter.queries, "queries sent by this test").toBeLessThanOrEqual(QUERY_BUDGET);
  });

  afterAll(async () => {
    await db.serviceLocation.deleteMany({ where: { id: { startsWith: run } } });
    await db.organization.deleteMany({ where: { id: { startsWith: run } } });
    await db.$disconnect();
  });

  it("pages at every size in exactly the database's ORDER BY name, id: no repeats, no skips", async () => {
    const expected = await databaseOrder();
    expect(expected).toHaveLength(NAMES.length + extra.length - 1); // all but the deleted row
    // QM-179: size 1 puts a page boundary between every pair of rows, ties included; 7 leaves a
    // short last page; 30 is exactly one full page with nothing after it; 100 is more than all.
    // Other sizes cross only boundaries size 1 already crosses, at a query per page.
    for (const limit of [1, 7, 30, 100]) {
      const { ids, sizes } = await walk({ ...base, limit });
      expect(ids, `limit ${limit}`).toEqual(expected);
      expect(new Set(ids).size).toBe(ids.length);
      // Every page but the last is full.
      expect(sizes.slice(0, -1).every((size) => size === limit), `limit ${limit}`).toBe(true);
    }
  });

  it("leaves out closed-for-today, switched-off and deleted rows before the limit", async () => {
    const all = await databaseOrder();
    const open = all.filter((rowId) => !notOpen.has(rowId));
    expect(open).toHaveLength(all.length - 3);
    expect(open).toEqual(expect.arrayContaining(["open_ist_closed_6th", "open_ny_closed_5th", "open_old_close"].map(id)));
    // QM-179: two queries a page here, and the previous test already pages at size 1. Size 2 puts a
    // boundary at every other row, so some pages end just before left-out rows and must still be
    // full, and the 27 open rows leave it a one-row last page; 9 fills exactly three pages with
    // nothing after; 100 is more than all.
    for (const limit of [2, 9, 100]) {
      const { ids, sizes } = await walk({ ...base, openOnly: true, limit });
      expect(ids, `limit ${limit}`).toEqual(open);
      expect(sizes.slice(0, -1).every((size) => size === limit), `limit ${limit}`).toBe(true);
    }
    // The query's rule and the DTO's per-row rule agree on every row.
    const { locations } = await listLocations(db, { ...base, limit: 100 }, NOW);
    const openByDto = locations.filter((l) => l.isQueueOpen && !l.closedForToday).map((l) => l.id);
    expect(openByDto).toEqual(open);
  });

  it("searches name and address in any letter case, every word, and pages the matches", async () => {
    const names = async (q: string[]) => (await listLocations(db, { ...base, q, limit: 100 }, NOW)).locations.map((l) => l.name);
    // 4 "apollo clinic" spellings and 6 of the extra rows (the deleted one is never listed).
    expect(await names(["APOLLO"])).toHaveLength(10);
    expect((await names(["apollo", "CLINIC"])).map((n) => n.toLowerCase())).toEqual(Array(4).fill("apollo clinic"));
    expect(await names(["शर्मा"])).toEqual(["डॉ. शर्मा क्लिनिक", "डॉ. शर्मा क्लिनिक"]);
    expect(await names(["nothing-matches-this"])).toEqual([]);
    // A word found only in the address, another only in the name.
    const road = await listLocations(db, { ...base, q: ["film", "care"], limit: 100 }, NOW);
    expect(road.locations.length).toBeGreaterThan(0);
    expect(road.locations.every((l) => l.address === "Film City Road" && /care/i.test(l.name))).toBe(true);

    const whole = (await listLocations(db, { ...base, q: ["apollo"], limit: 100 }, NOW)).locations.map((l) => l.id);
    for (const limit of [1, 3, 4]) {
      expect((await walk({ ...base, q: ["apollo"], limit })).ids).toEqual(whole);
    }
  });

  it("matches %, _ and \\ as the characters themselves", async () => {
    const names = async (word: string) => (await listLocations(db, { ...base, q: [word], limit: 100 }, NOW)).locations.map((l) => l.name);
    expect(await names("%")).toEqual(["100% Care"]);
    expect(await names("_")).toEqual(["Care_Plus"]);
    expect(await names("\\")).toEqual(["Back\\slash Clinic"]);
    expect(await names("care_plus")).toEqual(["Care_Plus"]);
    expect(await names("'")).toHaveLength(2);
  });
});
