import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../../../../generated/prisma/client";
import { signAccessToken } from "@/lib/auth/jwt";
import * as prismaModule from "@/lib/prisma";
import { resetRateLimiterForTests } from "@/lib/rate-limit";
import { dropAfterTasks } from "@/test/after-response";
import { testDatabaseUrl } from "@/test/testDatabase";
import { POST as walkInPost } from "./walk-in/route";

vi.mock("@/lib/queue/events", () => ({ publishQueueUpdate: vi.fn() }));

/**
 * QM-173 against a real Postgres: one staff member sends two walk-ins with the same idempotency key
 * to two of their clinics at the same moment. Each locks its own clinic row, so that lock doesn't
 * order them. One must get its ticket and the other 409 IDEMPOTENCY_KEY_CONFLICT, never a 500 from
 * the key's unique index. Runs only when TEST_DATABASE_URL names a migrated test database; CI sets it.
 */
const url = testDatabaseUrl();
const run = `qm173${Date.now().toString(36)}`;
const id = (name: string) => `${run}_${name}`;

/**
 * Holds each idempotency-key lookup until both requests have reached theirs, so without a lock on
 * the key both lookups miss before either inserts. A request that never arrives (it waits on a
 * lock instead) releases the other after `timeoutMs`.
 *
 * The test uses 1500 ms. Without the fix both requests reach their lookups within milliseconds, so
 * the barrier opens at the second arrival long before that. With it, the second request's
 * transaction stays open for the timeout plus the first one's work, which must stay well under
 * Prisma's 5000 ms interactive-transaction timeout even on a slow CI runner.
 */
function keyLookupBarrier(parties: number, timeoutMs: number) {
  let arrived = 0;
  let release!: () => void;
  const allArrived = new Promise<void>((resolve) => (release = resolve));
  return async () => {
    arrived += 1;
    if (arrived >= parties) release();
    await Promise.race([allArrived, new Promise((resolve) => setTimeout(resolve, timeoutMs))]);
  };
}

describe.skipIf(!url)("concurrent walk-ins with one key at two clinics (QM-173)", () => {
  let db: PrismaClient;

  beforeAll(async () => {
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    await db.organization.create({ data: { id: id("org"), name: "QM-173 Clinics", slug: id("org"), reviewStatus: "APPROVED" } });
    await db.user.create({
      data: { id: id("owner"), name: "Owner", email: `${id("owner")}@qm173.example`, passwordHash: "x", role: "SERVICE_PROVIDER" },
    });
    await db.serviceLocation.createMany({
      data: ["a", "b"].map((n) => ({ id: id(`loc${n}`), organizationId: id("org"), name: `QM-173 Clinic ${n}`, timezone: "Asia/Kolkata" })),
    });
  });

  afterAll(async () => {
    if (!db) return;
    const entries = await db.queueEntry.findMany({ where: { locationId: { startsWith: run } }, select: { id: true } });
    await db.auditLog.deleteMany({
      where: { OR: [{ entityId: { in: entries.map((e) => e.id) } }, { actorId: { startsWith: run } }] },
    });
    await db.queueEntry.deleteMany({ where: { locationId: { startsWith: run } } });
    await db.serviceLocation.deleteMany({ where: { id: { startsWith: run } } });
    await db.user.deleteMany({ where: { id: { startsWith: run } } });
    await db.organization.deleteMany({ where: { id: { startsWith: run } } });
    await db.$disconnect();
  });

  beforeEach(() => {
    resetRateLimiterForTests();
    dropAfterTasks();
    vi.restoreAllMocks();
  });

  const walkIn = async (location: string, idempotencyKey: string) => {
    const { token } = await signAccessToken({
      sub: id("owner"),
      email: `${id("owner")}@qm173.example`,
      role: "SERVICE_PROVIDER",
      organizationId: id("org"),
    });
    const request = new Request("http://localhost/api/v1/queue/walk-in", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ locationId: id(location), patientName: "Ravi", phoneNumber: "+919844444444", idempotencyKey }),
    });
    // An error thrown out of the handler is what Next.js answers with a 500.
    return walkInPost(request).then(
      (res) => res.status,
      () => 500,
    );
  };

  it("gives one walk-in its ticket and the other 409, never 500", async () => {
    const waitForBoth = keyLookupBarrier(2, 1500);
    // Every transaction the route opens sees a client whose idempotency-key lookup waits at the barrier.
    const realTransaction = db.$transaction.bind(db) as (fn: (tx: unknown) => unknown, opts?: unknown) => Promise<unknown>;
    vi.spyOn(db, "$transaction").mockImplementation(((fn: (tx: unknown) => unknown, opts?: unknown) =>
      realTransaction((tx) => {
        const client = tx as PrismaClient;
        const queueEntry = new Proxy(client.queueEntry, {
          get(target, prop, receiver) {
            if (prop !== "findUnique") return Reflect.get(target, prop, receiver);
            return async (args: Parameters<typeof target.findUnique>[0]) => {
              await waitForBoth();
              return target.findUnique(args);
            };
          },
        });
        return fn(
          new Proxy(client, {
            get: (target, prop, receiver) => (prop === "queueEntry" ? queueEntry : Reflect.get(target, prop, receiver)),
          }),
        );
      }, opts)) as never);
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue(db);

    const key = `${id("desk")}-key`;
    const statuses = await Promise.all([walkIn("loca", key), walkIn("locb", key)]);

    expect(statuses.sort()).toEqual([201, 409]);
    expect(await db.queueEntry.count({ where: { locationId: { startsWith: run } } })).toBe(1);
  });
});
