import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Prisma, PrismaClient } from "../../../generated/prisma/client";
import { fetchInsightTotals } from "@/lib/insights/query";
import { testDatabaseUrl } from "@/test/testDatabase";
import { allocateQueueEntry } from "./token";
import { dueWalkIns, ERASED_WALK_IN_NAME, eraseOldWalkInDetails } from "./walkInRetention";

/**
 * QM-228 and QM-233 against a real Postgres: a walk-in's name, phone, age, gender and visit notes go
 * 90 days after the visit, and nothing else changes. Runs only when TEST_DATABASE_URL names a
 * database prepared by `prisma migrate deploy`.
 *
 * The sweep covers the whole table and other suites share it. So the clock stays real, only this
 * suite's rows are old, and each test runs in a transaction that is rolled back (`rolledBack`): no
 * other suite's sweep sees these rows, and none of theirs is changed (one of theirs that is
 * due is only locked until the rollback). Rows that must be taken first
 * by a limited batch are dated 1970, before any other suite's.
 */
const url = testDatabaseUrl();
const run = `qm228${Date.now().toString(36)}`;
const id = (name: string) => `${run}_${name}`;
const PHONE = "+919000022800";
const now = new Date();
const DAY_MS = 86_400_000;
/** What staff may add to a walk-in, and what is left of it once erased. */
const DETAILS = { age: 41, gender: "FEMALE", notes: "Asha asked for a callback" } as const;
const NO_DETAILS = { age: null, gender: null, notes: null };
const daysAgo = (days: number) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - days * DAY_MS);
/** The `n`th day of 1970. */
const longAgo = (n: number) => new Date(n * DAY_MS);

describe.skipIf(!url)("a walk-in's details after 90 days (QM-228, QM-233)", { timeout: 60_000 }, () => {
  let db: PrismaClient;
  let token = 0;

  class Rollback extends Error {}
  async function rolledBack(work: (tx: Prisma.TransactionClient) => Promise<void>): Promise<void> {
    await db
      .$transaction(
        async (tx) => {
          await work(tx);
          throw new Rollback();
        },
        { maxWait: 20_000, timeout: 40_000 },
      )
      .catch((err: unknown) => {
        if (!(err instanceof Rollback)) throw err;
      });
  }

  function add(tx: Prisma.TransactionClient, name: string, queueDate: Date, data: Partial<Prisma.QueueEntryUncheckedCreateInput> = {}) {
    token += 1;
    return tx.queueEntry.create({
      data: {
        id: id(name),
        locationId: id("loc"),
        patientName: "Asha Rao",
        phoneNumber: PHONE,
        tokenNumber: token,
        queueDate,
        entryType: "WALK_IN",
        status: "COMPLETED",
        ...data,
      },
    });
  }
  const row = (tx: Prisma.TransactionClient, name: string) => tx.queueEntry.findUniqueOrThrow({ where: { id: id(name) } });
  const erasedCount = (tx: Prisma.TransactionClient) =>
    tx.queueEntry.count({ where: { id: { startsWith: run }, patientName: ERASED_WALK_IN_NAME, phoneNumber: "" } });

  beforeAll(async () => {
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    await db.organization.create({ data: { id: id("org"), name: "QM-228", slug: id("org"), reviewStatus: "APPROVED" } });
    await db.serviceLocation.create({ data: { id: id("loc"), organizationId: id("org"), name: "Open" } });
    await db.serviceLocation.create({ data: { id: id("gone"), organizationId: id("org"), name: "Deleted", deletedAt: now } });
    await db.user.create({ data: { id: id("visitor"), name: "Asha Rao", email: `${id("visitor")}@qm228.example`, passwordHash: "x" } });
  });

  afterAll(async () => {
    if (!db) return;
    await db.queueEntry.deleteMany({ where: { id: { startsWith: run } } });
    await db.user.deleteMany({ where: { id: { startsWith: run } } });
    await db.serviceLocation.deleteMany({ where: { id: { startsWith: run } } });
    await db.organization.deleteMany({ where: { id: { startsWith: run } } });
    await db.$disconnect();
  });

  it("keeps them on day 90 and erases them on day 91, and nothing else on the ticket changes", async () => {
    await rolledBack(async (tx) => {
      const kept = await add(tx, "day90", daysAgo(90), DETAILS);
      const before = await add(tx, "day91", daysAgo(91), {
        ...DETAILS,
        smsConsent: true,
        completedAt: new Date(now.getTime() - 91 * DAY_MS),
        idempotencyKey: id("key"),
      });
      expect(await eraseOldWalkInDetails(tx, now)).toBeGreaterThanOrEqual(1);
      expect(await row(tx, "day90")).toEqual(kept);
      expect(await row(tx, "day91")).toEqual({ ...before, ...NO_DETAILS, patientName: ERASED_WALK_IN_NAME, phoneNumber: "", anonymizedAt: now });
    });
  });

  it("clears the age, gender and notes a ticket kept when only its name and phone were removed (QM-233)", async () => {
    await rolledBack(async (tx) => {
      const handled = { patientName: ERASED_WALK_IN_NAME, phoneNumber: "", anonymizedAt: daysAgo(5) };
      const partial = { age: { age: 0 }, gender: { gender: "MALE" }, notes: { notes: "" } } as const;
      for (const [name, left] of Object.entries(partial)) await add(tx, name, daysAgo(95), { ...handled, ...left });
      const before = await add(tx, "all", daysAgo(95), { ...handled, ...DETAILS });
      const clean = await add(tx, "clean", daysAgo(95), handled);
      await eraseOldWalkInDetails(tx, now);
      for (const name of Object.keys(partial)) expect(await row(tx, name)).toMatchObject(NO_DETAILS);
      expect(await row(tx, "all")).toEqual({ ...before, ...NO_DETAILS, anonymizedAt: now });
      // Nothing was left on this one, so it isn't written again.
      expect(await row(tx, "clean")).toEqual(clean);
    });
  });

  it("finds the due tickets through the index that holds only walk-ins with details left (QM-233)", async () => {
    await rolledBack(async (tx) => {
      // On a small table other plans cost about the same. Without a full read or a sort, only an index
      // in date order is left, and Postgres can use this one only if it covers the sweep's condition.
      await tx.$executeRaw`SET LOCAL enable_seqscan = off`;
      await tx.$executeRaw`SET LOCAL enable_sort = off`;
      const plan = await tx.$queryRaw<{ "QUERY PLAN": string }[]>`EXPLAIN ${dueWalkIns(now, 500)}`;
      expect(plan.map((line) => line["QUERY PLAN"]).join("\n")).toContain("QueueEntry_walk_in_details_due_idx");
    });
  });

  it("covers a ticket in any status, and one at a deleted location", async () => {
    const statuses = ["WAITING", "NOTIFIED", "IN_PROGRESS", "COMPLETED", "CANCELLED", "NO_SHOW", "EXPIRED"] as const;
    await rolledBack(async (tx) => {
      for (const status of statuses) await add(tx, status, daysAgo(91), { status });
      await add(tx, "goneloc", daysAgo(91), { locationId: id("gone") });
      await eraseOldWalkInDetails(tx, now);
      expect(await erasedCount(tx)).toBe(statuses.length + 1);
      for (const status of statuses) expect((await row(tx, status)).status).toBe(status);
    });
  });

  it("leaves an online visitor's old ticket alone, also once its account is gone", async () => {
    await rolledBack(async (tx) => {
      const online = await add(tx, "online", daysAgo(400), { entryType: "ONLINE", userId: id("visitor"), ...DETAILS });
      const deleted = await add(tx, "deleted", daysAgo(400), { entryType: "ONLINE", ...DETAILS, patientName: "Deleted user", phoneNumber: "", anonymizedAt: daysAgo(300) });
      await eraseOldWalkInDetails(tx, now);
      expect(await row(tx, "online")).toEqual(online);
      expect(await row(tx, "deleted")).toEqual(deleted);
    });
  });

  it("clears the provider's message id, which leads to the number, on erased tickets only", async () => {
    await rolledBack(async (tx) => {
      const log = { channel: "SMS", status: "FAILED", errorMessage: "SMS_SEND_FAILED" } as const;
      for (const [name, days] of [["logold", 91], ["lognew", 90]] as const) {
        await add(tx, name, daysAgo(days));
        await tx.notificationLog.create({ data: { ...log, id: id(name), queueEntryId: id(name), providerMessageId: `SM${name}` } });
      }
      await eraseOldWalkInDetails(tx, now);
      expect(await tx.notificationLog.findUnique({ where: { id: id("logold") } })).toMatchObject({ ...log, providerMessageId: null });
      expect(await tx.notificationLog.findUnique({ where: { id: id("lognew") } })).toMatchObject({ providerMessageId: "SMlognew" });
    });
  });

  it("leaves Insights totals identical", async () => {
    await rolledBack(async (tx) => {
      const at = (minutes: number) => new Date(daysAgo(95).getTime() + minutes * 60_000);
      await add(tx, "served", daysAgo(95), { ...DETAILS, createdAt: at(0), visitStartedAt: at(10), completedAt: at(25) });
      await add(tx, "noshow", daysAgo(95), { ...DETAILS, status: "NO_SHOW" });
      await add(tx, "never", daysAgo(95), { status: "WAITING" });
      await add(tx, "web", daysAgo(95), { entryType: "ONLINE", userId: id("visitor"), status: "CANCELLED" });
      const totals = () => fetchInsightTotals(tx, { organizationId: id("org"), locationId: null, days: 200, now });
      const before = await totals();
      expect(before).toMatchObject({ totalEntries: 4, walkInCount: 3, totalServed: 1, timedVisits: 1, waitSeconds: 600, serviceSeconds: 900 });
      await eraseOldWalkInDetails(tx, now);
      expect(await erasedCount(tx)).toBe(3);
      expect(await totals()).toEqual(before);
    });
  });

  it("takes at most a batch at a time, oldest first, up to the run's limit, and the next run goes on", async () => {
    await rolledBack(async (tx) => {
      for (let n = 1; n <= 5; n += 1) await add(tx, `batch${n}`, longAgo(n));
      expect(await eraseOldWalkInDetails(tx, now, { batchSize: 3, maxBatches: 1 })).toBe(3);
      expect((await row(tx, "batch3")).phoneNumber).toBe("");
      expect((await row(tx, "batch4")).phoneNumber).toBe(PHONE);
      await add(tx, "batch6", longAgo(6));
      expect(await eraseOldWalkInDetails(tx, now, { batchSize: 1, maxBatches: 2 })).toBe(2);
      expect((await row(tx, "batch6")).phoneNumber).toBe(PHONE);
      // Unlimited in practice: runs until a batch comes back short.
      await eraseOldWalkInDetails(tx, now, { batchSize: 2 });
      expect(await erasedCount(tx)).toBe(6);
    });
  });

  it("changes nothing on a second run", async () => {
    await rolledBack(async (tx) => {
      await add(tx, "twice", daysAgo(91), DETAILS);
      await eraseOldWalkInDetails(tx, now);
      const once = await row(tx, "twice");
      expect(once.anonymizedAt).toEqual(now);
      await eraseOldWalkInDetails(tx, new Date(now.getTime() + 1));
      expect(await row(tx, "twice")).toEqual(once);
    });
  });

  it("two instances at once don't wait for each other or take the same ticket", async () => {
    // Committed, so both transactions see it, and so does another suite's sweep, which may erase it
    // first. So `first` takes the row's lock before sweeping (waiting out such a sweep), and the test
    // reads which sweep stamped the ticket.
    await add(db, "race", longAgo(1));
    const second = new Date(now.getTime() + 1);
    await rolledBack(async (first) => {
      await first.$queryRaw`SELECT id FROM "QueueEntry" WHERE id = ${id("race")} FOR UPDATE`;
      await eraseOldWalkInDetails(first, now);
      expect((await row(first, "race")).phoneNumber).toBe("");
      await rolledBack(async (other) => {
        await other.$executeRaw`SET LOCAL lock_timeout = '2s'`;
        await eraseOldWalkInDetails(other, second);
        expect((await row(other, "race")).anonymizedAt).not.toEqual(second);
      });
    });
  });

  it("refuses the erased walk-in's old request key instead of issuing a ticket or showing it", async () => {
    await rolledBack(async (tx) => {
      await add(tx, "replay", daysAgo(91), { idempotencyKey: id("replaykey") });
      await eraseOldWalkInDetails(tx, now);
      const replay = await allocateQueueEntry(tx as unknown as PrismaClient, {
        locationId: id("loc"),
        userId: null,
        patientName: "Asha Rao",
        phoneNumber: PHONE,
        smsConsent: false,
        entryType: "WALK_IN",
        idempotencyKey: id("replaykey"),
      });
      expect(replay).toMatchObject({ ok: false, status: 409, code: "IDEMPOTENCY_KEY_CONFLICT" });
    });
  });
});
