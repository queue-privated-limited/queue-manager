import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../../generated/prisma/client";
import { POST as walkInPost } from "@/app/api/v1/queue/walk-in/route";
import { signAccessToken } from "@/lib/auth/jwt";
import * as prismaModule from "@/lib/prisma";
import { resetRateLimiterForTests } from "@/lib/rate-limit";
import { dropAfterTasks } from "@/test/after-response";
import { testDatabaseUrl } from "@/test/testDatabase";
import { deleteAccountData } from "./deleteAccount";

vi.mock("@/lib/queue/events", () => ({ publishQueueUpdate: vi.fn() }));

/**
 * QM-172 against a real Postgres: a walk-in's idempotency key is stored as
 * "walkin:<staffId>:<key>", so deleting the staff account must clear those keys, and only those.
 * Runs only when TEST_DATABASE_URL names a migrated test database; CI sets it.
 */
const url = testDatabaseUrl();
const run = `qm172${Date.now().toString(36)}`;
const id = (name: string) => `${run}_${name}`;
// Differs from meera's id only where hers has "_", which an unescaped LIKE pattern matches as any character.
const lookalike = `${run}xmeera`;

describe.skipIf(!url)("deleting a staff account clears its walk-in idempotency keys (QM-172)", () => {
  let db: PrismaClient;

  beforeAll(async () => {
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    await db.organization.create({ data: { id: id("org"), name: "QM-172 Clinics", slug: id("org"), reviewStatus: "APPROVED" } });
    await db.serviceLocation.create({
      data: { id: id("loc"), organizationId: id("org"), name: "QM-172 desk", timezone: "Asia/Kolkata" },
    });
    await db.user.createMany({
      data: ["meera", "kiran"].map((name) => ({
        id: id(name),
        name,
        email: `${id(name)}@qm172.example`,
        passwordHash: "x",
        role: "OPERATOR" as const,
      })),
    });
    await db.user.create({
      data: { id: lookalike, name: "lookalike", email: `${lookalike}@qm172.example`, passwordHash: "x", role: "OPERATOR" },
    });
    await db.locationOperator.createMany({
      data: [id("meera"), id("kiran"), lookalike].map((userId) => ({ locationId: id("loc"), userId })),
    });
  });

  afterAll(async () => {
    if (!db) return;
    const entries = await db.queueEntry.findMany({ where: { locationId: id("loc") }, select: { id: true } });
    await db.auditLog.deleteMany({
      where: {
        OR: [
          { entityId: { in: entries.map((e) => e.id) } },
          { entityId: { startsWith: run } },
          { actorId: { startsWith: run } },
        ],
      },
    });
    await db.queueEntry.deleteMany({ where: { locationId: id("loc") } });
    await db.serviceLocation.deleteMany({ where: { id: { startsWith: run } } });
    await db.user.deleteMany({ where: { id: { startsWith: run } } });
    await db.organization.deleteMany({ where: { id: { startsWith: run } } });
    await db.$disconnect();
  });

  beforeEach(() => {
    resetRateLimiterForTests();
    dropAfterTasks();
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue(db);
  });

  const walkIn = async (staffId: string, idempotencyKey: string) => {
    const { token } = await signAccessToken({ sub: staffId, email: `${staffId}@qm172.example`, role: "OPERATOR" });
    const res = await walkInPost(
      new Request("http://localhost/api/v1/queue/walk-in", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ locationId: id("loc"), patientName: "Walk-in patient", idempotencyKey }),
      }),
    );
    expect(res.status).toBe(201);
    return ((await res.json()) as { entry: { id: string } }).entry.id;
  };

  it("leaves no walk-in key holding the deleted staff member's id, and keeps another's keys", async () => {
    const meeraTicket = await walkIn(id("meera"), `${run}-meera-key`);
    const kiranTicket = await walkIn(id("kiran"), `${run}-kiran-key`);
    const lookalikeTicket = await walkIn(lookalike, `${run}-lookalike-key`);
    const meeraPrefix = `walkin:${id("meera")}:`;
    expect((await db.queueEntry.findUnique({ where: { id: meeraTicket } }))?.idempotencyKey).toBe(
      `${meeraPrefix}${run}-meera-key`,
    );

    await db.$transaction((tx) => deleteAccountData(tx, id("meera")));

    // Compared in JS: Prisma's startsWith doesn't escape LIKE wildcards, so it would also count lookalike keys.
    const keys = await db.queueEntry.findMany({ where: { idempotencyKey: { not: null } }, select: { idempotencyKey: true } });
    expect(keys.filter((e) => e.idempotencyKey?.startsWith(meeraPrefix))).toEqual([]);
    // The walk-in itself stays: it is the clinic's record of the visit, not the staff member's.
    expect(await db.queueEntry.findUnique({ where: { id: meeraTicket }, select: { idempotencyKey: true } })).toEqual({
      idempotencyKey: null,
    });
    expect((await db.queueEntry.findUnique({ where: { id: kiranTicket } }))?.idempotencyKey).toBe(
      `walkin:${id("kiran")}:${run}-kiran-key`,
    );
    expect((await db.queueEntry.findUnique({ where: { id: lookalikeTicket } }))?.idempotencyKey).toBe(
      `walkin:${lookalike}:${run}-lookalike-key`,
    );
  });
});
