import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ACTIVE_TICKET_LIMIT_MESSAGE, MAX_ACTIVE_TICKETS } from "@qm/shared";
import { PrismaClient } from "../../../../../generated/prisma/client";
import { signAccessToken } from "@/lib/auth/jwt";
import * as prismaModule from "@/lib/prisma";
import { allocateQueueEntry } from "@/lib/queue/token";
import { resetRateLimiterForTests } from "@/lib/rate-limit";
import { dropAfterTasks } from "@/test/after-response";
import { testDatabaseUrl } from "@/test/testDatabase";
import { PATCH as statusPatch } from "./[id]/status/route";
import { POST as joinPost } from "./join/route";
import { POST as walkInPost } from "./walk-in/route";

vi.mock("@/lib/queue/events", () => ({ publishQueueUpdate: vi.fn() }));

/**
 * QM-74 against a real Postgres: a visitor holds at most MAX_ACTIVE_TICKETS active tickets
 * (WAITING, NOTIFIED, IN_PROGRESS) across all clinics. Joins sent at the same moment to different
 * clinics lock different clinic rows, so only the per-account lock keeps them from all passing.
 * Runs only when TEST_DATABASE_URL names a migrated test database; CI sets it.
 */
const url = testDatabaseUrl();
const run = `qm74${Date.now().toString(36)}`;
const id = (name: string) => `${run}_${name}`;
const CLINICS = 8;
const clinic = (n: number) => id(`loc${n}`);

describe.skipIf(!url)("active ticket cap across clinics (QM-74)", () => {
  let db: PrismaClient;

  beforeAll(async () => {
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    await db.organization.create({ data: { id: id("org"), name: "QM-74 Clinics", slug: id("org"), reviewStatus: "APPROVED" } });
    await db.user.createMany({
      data: [
        { id: id("owner"), name: "Owner", email: `${id("owner")}@qm74.example`, passwordHash: "x", role: "SERVICE_PROVIDER" },
        ...["asha", "ravi", "neha"].map((name) => ({
          id: id(name),
          name,
          email: `${id(name)}@qm74.example`,
          passwordHash: "x",
          role: "USER" as const,
          phone: "+919833333333",
        })),
      ],
    });
    await db.serviceLocation.createMany({
      data: Array.from({ length: CLINICS }, (_, n) => ({
        id: clinic(n),
        organizationId: id("org"),
        name: `QM-74 Clinic ${n}`,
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

  const bearer = async (who: string, role: "SERVICE_PROVIDER" | "USER") => {
    const { token } = await signAccessToken({
      sub: id(who),
      email: `${id(who)}@qm74.example`,
      role,
      ...(role === "SERVICE_PROVIDER" ? { organizationId: id("org") } : {}),
    });
    return `Bearer ${token}`;
  };
  const post = async (path: string, who: string, role: "SERVICE_PROVIDER" | "USER", body: unknown) =>
    new Request(`http://localhost/api/v1/queue/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: await bearer(who, role) },
      body: JSON.stringify(body),
    });
  const join = async (who: string, n: number, idempotencyKey = `${id(who)}-join-${n}-${Math.random()}`) =>
    joinPost(await post("join", who, "USER", { locationId: clinic(n), smsConsent: false, idempotencyKey }));
  const setStatus = async (entryId: string, body: Record<string, unknown>) =>
    statusPatch(
      new Request(`http://localhost/api/v1/queue/${entryId}/status`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: await bearer("owner", "SERVICE_PROVIDER") },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ id: entryId }) },
    );
  const activeCount = (who: string) =>
    db.queueEntry.count({ where: { userId: id(who), status: { in: ["WAITING", "NOTIFIED", "IN_PROGRESS"] } } });

  it("refuses the join past the cap, frees a place when a ticket ends, and never refuses a bring-back", async () => {
    const tickets: string[] = [];
    for (let n = 0; n < MAX_ACTIVE_TICKETS; n++) {
      const res = await join("asha", n, `${id("asha")}-key-${n}`);
      expect(res.status).toBe(201);
      tickets.push(((await res.json()) as { entry: { id: string } }).entry.id);
    }

    const refused = await join("asha", MAX_ACTIVE_TICKETS);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({
      error: { code: "ACTIVE_TICKET_LIMIT", message: ACTIVE_TICKET_LIMIT_MESSAGE, details: { limit: MAX_ACTIVE_TICKETS } },
    });
    expect(await activeCount("asha")).toBe(MAX_ACTIVE_TICKETS);

    // Retrying a join that went through returns the ticket it made, even at the cap.
    const retried = await join("asha", MAX_ACTIVE_TICKETS - 1, `${id("asha")}-key-${MAX_ACTIVE_TICKETS - 1}`);
    expect(retried.status).toBe(200);
    expect(((await retried.json()) as { entry: { id: string } }).entry.id).toBe(tickets[MAX_ACTIVE_TICKETS - 1]);

    // A desk walk-in, even with her phone number, has no account and isn't capped.
    const walkIn = await walkInPost(
      await post("walk-in", "owner", "SERVICE_PROVIDER", {
        locationId: clinic(MAX_ACTIVE_TICKETS),
        patientName: "Asha",
        phoneNumber: "+919833333333",
      }),
    );
    expect(walkIn.status).toBe(201);

    // An ended ticket doesn't count: the desk marks the first one missed, and she can join elsewhere.
    const missed = tickets[0] ?? "";
    expect((await setStatus(missed, { status: "NO_SHOW" })).status).toBe(200);
    expect((await join("asha", MAX_ACTIVE_TICKETS + 1)).status).toBe(201);
    expect(await activeCount("asha")).toBe(MAX_ACTIVE_TICKETS);

    // Bringing the missed ticket back puts her over the cap, and the desk is never refused for it.
    expect((await setStatus(missed, { status: "WAITING" })).status).toBe(200);
    expect(await activeCount("asha")).toBe(MAX_ACTIVE_TICKETS + 1);
    expect((await join("asha", MAX_ACTIVE_TICKETS + 2)).status).toBe(409);
  });

  const allocate = (who: string, n: number) =>
    allocateQueueEntry(db, {
      locationId: clinic(n),
      userId: id(who),
      patientName: who,
      phoneNumber: "+919833333333",
      smsConsent: false,
      entryType: "ONLINE",
      actorId: id(who),
    });

  it("lets only one of two joins sent at the same moment take the last place", async () => {
    for (let n = 0; n < MAX_ACTIVE_TICKETS - 1; n++) expect((await join("ravi", n)).status).toBe(201);

    // Through the route: one gets the place, the other the cap message.
    const results = await Promise.all([join("ravi", CLINICS - 2), join("ravi", CLINICS - 1)]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await activeCount("ravi")).toBe(MAX_ACTIVE_TICKETS);

    // Straight at the allocation, several times over: the visitor leaves the ticket that got the last
    // place, then two joins race for it again.
    for (let round = 0; round < 5; round++) {
      await db.queueEntry.updateMany({
        where: { userId: id("ravi"), locationId: { in: [clinic(CLINICS - 2), clinic(CLINICS - 1)] } },
        data: { status: "CANCELLED" },
      });
      const raced = await Promise.all([allocate("ravi", CLINICS - 2), allocate("ravi", CLINICS - 1)]);
      expect(raced.filter((r) => r.ok)).toHaveLength(1);
      expect(raced.find((r) => !r.ok)).toMatchObject({ code: "ACTIVE_TICKET_LIMIT" });
      expect(await activeCount("ravi")).toBe(MAX_ACTIVE_TICKETS);
    }
  });

  it("holds the cap when one visitor joins every clinic at once", async () => {
    const results = await Promise.all(Array.from({ length: CLINICS }, (_, n) => allocate("neha", n)));
    expect(results.filter((r) => r.ok)).toHaveLength(MAX_ACTIVE_TICKETS);
    expect(results.filter((r) => !r.ok).map((r) => !r.ok && r.code)).toEqual(
      Array(CLINICS - MAX_ACTIVE_TICKETS).fill("ACTIVE_TICKET_LIMIT"),
    );
    expect(await activeCount("neha")).toBe(MAX_ACTIVE_TICKETS);
  });
});
