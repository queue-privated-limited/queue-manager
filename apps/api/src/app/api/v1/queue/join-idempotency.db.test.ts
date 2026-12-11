import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../../../../generated/prisma/client";
import { signAccessToken } from "@/lib/auth/jwt";
import * as prismaModule from "@/lib/prisma";
import { resetRateLimiterForTests } from "@/lib/rate-limit";
import { dropAfterTasks } from "@/test/after-response";
import { testDatabaseUrl } from "@/test/testDatabase";
import { POST as joinPost } from "./join/route";

vi.mock("@/lib/queue/events", () => ({ publishQueueUpdate: vi.fn() }));

/**
 * QM-152 against a real Postgres: a join's idempotency key belongs to the account that sent it.
 * Another account sending the same key gets its own ticket, not a 409 that reveals the key is in
 * use, and each account's retry still returns its own ticket.
 * Runs only when TEST_DATABASE_URL names a migrated test database; CI sets it.
 */
const url = testDatabaseUrl();
const run = `qm152${Date.now().toString(36)}`;
const id = (name: string) => `${run}_${name}`;

describe.skipIf(!url)("join idempotency keys are per account (QM-152)", () => {
  let db: PrismaClient;

  beforeAll(async () => {
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    await db.organization.create({ data: { id: id("org"), name: "QM-152 Clinics", slug: id("org"), reviewStatus: "APPROVED" } });
    await db.user.createMany({
      data: ["asha", "ravi"].map((name) => ({
        id: id(name),
        name,
        email: `${id(name)}@qm152.example`,
        passwordHash: "x",
        role: "USER" as const,
        phone: "+919833333333",
      })),
    });
    await db.serviceLocation.createMany({
      data: ["loc1", "loc2"].map((loc) => ({
        id: id(loc),
        organizationId: id("org"),
        name: `QM-152 ${loc}`,
        timezone: "Asia/Kolkata",
      })),
    });
  });

  afterAll(async () => {
    if (!db) return;
    const entries = await db.queueEntry.findMany({ where: { locationId: { startsWith: run } }, select: { id: true } });
    await db.auditLog.deleteMany({
      where: {
        OR: [
          { entityId: { in: entries.map((e) => e.id) } },
          { entityId: { startsWith: run } },
          { actorId: { startsWith: run } },
        ],
      },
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
    vi.spyOn(prismaModule, "getPrisma").mockReturnValue(db);
  });

  const join = async (who: string, loc: string, idempotencyKey: string) => {
    const { token } = await signAccessToken({ sub: id(who), email: `${id(who)}@qm152.example`, role: "USER" });
    return joinPost(
      new Request("http://localhost/api/v1/queue/join", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ locationId: id(loc), smsConsent: false, idempotencyKey }),
      }),
    );
  };
  const entryId = async (res: Response) => ((await res.json()) as { entry: { id: string } }).entry.id;

  it("lets two accounts join with the same key, and replays each account's own ticket", async () => {
    const key = `${run}-shared-key`;

    const asha = await join("asha", "loc1", key);
    expect(asha.status).toBe(201);
    const ashaTicket = await entryId(asha);

    // Ravi joins the same clinic with Asha's key: a ticket of his own, no sign she used it.
    const ravi = await join("ravi", "loc1", key);
    expect(ravi.status).toBe(201);
    const raviTicket = await entryId(ravi);
    expect(raviTicket).not.toBe(ashaTicket);

    const ashaRetry = await join("asha", "loc1", key);
    expect(ashaRetry.status).toBe(200);
    expect(await entryId(ashaRetry)).toBe(ashaTicket);

    const raviRetry = await join("ravi", "loc1", key);
    expect(raviRetry.status).toBe(200);
    expect(await entryId(raviRetry)).toBe(raviTicket);

    const owners = await db.queueEntry.findMany({ where: { id: { in: [ashaTicket, raviTicket] } }, select: { userId: true } });
    expect(owners.map((e) => e.userId).sort()).toEqual([id("asha"), id("ravi")]);
  });

  it("never matches another account's stored key, even when the key is written like one", async () => {
    // Asha's stored key is "join:<asha id>:<key>"; Ravi's key is stored under his own id.
    const key = `${run}-crafted`;
    expect((await join("asha", "loc2", key)).status).toBe(201);
    const crafted = await join("ravi", "loc2", `join:${id("asha")}:${key}`);
    expect(crafted.status).toBe(201);
  });

  it("still refuses an account's own key reused for a different clinic", async () => {
    // Asha used this key at loc2 in the test above.
    const reused = await join("asha", "loc1", `${run}-crafted`);
    expect(reused.status).toBe(409);
    expect(((await reused.json()) as { error: { code: string } }).error.code).toBe("IDEMPOTENCY_KEY_CONFLICT");
  });
});
